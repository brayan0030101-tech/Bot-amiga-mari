/** Subir un cliente a Zoho: el candado de escritura, el piloto, la regla de Colombia, la comprobación de dueño y que «ver» no escriba. */
import { describe, it, expect, beforeEach } from "vitest";
import { createTestMiniflare } from "../helpers/miniflareSetup";
import { Db } from "../../src/db/client";
import { SettingsRepo } from "../../src/db/settings";
import { subirCliente, configuracionSubida } from "../../member/crm-zohosubida.local";
import { renderSubidas } from "../../member/crm-subidas.local";
import { crearNota, olvidarDuenos, ZohoError } from "../../member/crm-zohoapi.local";
import type { Env } from "../../src/env";

let env: Env;
let db: Db;
let st: SettingsRepo;
const NOW = Date.UTC(2026, 11, 1, 12, 0);
const H = 3600_000;
const META = { ciudadResidencia: "Madrid, España", ciudadCompra: "Medellín", entregaInmediataOFutura: "inmediata", ahorroDisponible: "20 mil euros", capacidadMensual: "800", tipoEmpleo: "empleado", ingresosMensuales: "3000" };
const json = (o: unknown, status = 200) => new Response(JSON.stringify(o), { status });

interface Llamada { url: string; metodo: string; cuerpo: string }
function zohoFalso(opts: { existente?: { id: string; dueno: string } } = {}) {
  const llamadas: Llamada[] = [];
  const f = async (url: string, init?: RequestInit) => {
    const metodo = (init?.method ?? "GET").toUpperCase();
    llamadas.push({ url, metodo, cuerpo: String(init?.body ?? "") });
    if (url.includes("/oauth/")) return json({ access_token: "tok", expires_in: 3600 });
    if (url.includes("/users")) return json({ users: [{ id: "111", full_name: "Asesora Uno" }] });
    if (url.includes("/coql")) {
      const q = String(init?.body ?? "");
      if (q.includes("from Leads") && opts.existente) return json({ data: [{ id: opts.existente.id, First_Name: "A", Last_Name: "B", Mobile: "+34600000001", Email: "ana@ejemplo.com", Lead_Status: "Nuevo", Created_Time: "2026-11-01T10:00:00Z" }] });
      return json({ data: [] });
    }
    if (/\/Leads\/\d+\?fields=Owner/.test(url)) return json({ data: [{ Owner: { id: opts.existente?.dueno ?? "111", name: "Otra Persona" } }] });
    if (url.endsWith("/Leads") && metodo === "POST") return json({ data: [{ status: "success", details: { id: "900000000000001" } }] });
    if (url.includes("/Notes") && metodo === "POST") return json({ data: [{ status: "success", details: { id: "900000000000002" } }] });
    return json({});
  };
  return { f: f as never, llamadas, escrituras: () => llamadas.filter((l) => l.metodo !== "GET" && !l.url.includes("/oauth/") && !l.url.includes("/coql")) };
}

async function conversacion(id: string, canalUsuario: string, canal = "zernio") {
  await db.run("INSERT INTO conversations (id, channel, channel_user_id, display_name, started_at, last_message_at) VALUES (?,?,?,?,?,?)", [id, canal, canalUsuario, "ana prueba", NOW - 100 * H, NOW - 50 * H]);
  await db.run("INSERT INTO leads (id, conversation_id, name, contact, intent, metadata, status, created_at, updated_at) VALUES (?,?,?,?,?,?,?,?,?)", [`l-${id}`, id, "Ana Prueba", "ana@ejemplo.com, +34600000001", "compra", JSON.stringify(META), "new", NOW - 100 * H, NOW - 100 * H]);
}

beforeEach(async () => {
  const mf = await createTestMiniflare();
  const d1 = (await mf.getD1Database("DB")) as any;
  db = new Db(d1);
  st = new SettingsRepo(db);
  olvidarDuenos();
  env = { DB: d1, BUSINESS_NAME: "Bekai Colombia", ZOHO_CLIENT_ID: "cid", ZOHO_CLIENT_SECRET: "csec" } as unknown as Env;
  await st.set("zoho_refresh_nuevo", "llave");
  await conversacion("zernio:34600000001", "34600000001");
});

describe("candado de escritura", () => {
  it("con el interruptor apagado ninguna escritura llega a Zoho", async () => {
    const z = zohoFalso();
    await expect(crearNota(env, "123456", "hola", z.f)).rejects.toThrow(/apagada/);
    expect(z.escrituras()).toHaveLength(0);
  });
});

describe("subirCliente", () => {
  it("«ver» no escribe nada aunque el interruptor esté activo", async () => {
    await st.set("zoho_escritura", "activo");
    await st.set("bot_zoho_fuente", "Redes sociales");
    const z = zohoFalso();
    const r = await subirCliente(env, "zernio:34600000001", { soloVer: true, f: z.f, now: NOW });
    expect(r.estado).toBe("creado");
    expect(z.escrituras()).toHaveLength(0);
  });
  it("sin la fuente configurada no sube", async () => {
    await st.set("zoho_escritura", "activo");
    const r = await subirCliente(env, "zernio:34600000001", { f: zohoFalso().f, now: NOW });
    expect(r).toEqual({ estado: "no_corresponde", motivo: expect.stringContaining("bot_zoho_fuente") });
    expect((await configuracionSubida(env)).faltan).toHaveLength(1);
  });
  it("apagado: no sube", async () => {
    await st.set("bot_zoho_fuente", "Redes sociales");
    const z = zohoFalso();
    const r = await subirCliente(env, "zernio:34600000001", { f: z.f, now: NOW });
    expect(r.estado).toBe("no_corresponde");
    expect(z.escrituras()).toHaveLength(0);
  });
  it("piloto: solo la conversación autorizada", async () => {
    await st.set("zoho_escritura", "piloto");
    await st.set("bot_zoho_fuente", "Redes sociales");
    const z = zohoFalso();
    expect((await subirCliente(env, "zernio:34600000001", { f: z.f, now: NOW })).estado).toBe("no_corresponde");
    expect(z.escrituras()).toHaveLength(0);
    await st.set("bot_zoho_ids", "zernio:34600000001");
    const r = await subirCliente(env, "zernio:34600000001", { f: z.f, now: NOW });
    expect(r).toEqual({ estado: "creado", leadId: "900000000000001" });
    const cuerpo = z.escrituras().map((e) => e.cuerpo).join("\n");
    expect(cuerpo).toContain("Redes sociales");
    expect(cuerpo).not.toMatch(/\bbot\b/i);
  });
  it("no sube dos veces la misma conversación", async () => {
    await st.set("zoho_escritura", "activo");
    await st.set("bot_zoho_fuente", "Redes sociales");
    const z = zohoFalso();
    await subirCliente(env, "zernio:34600000001", { f: z.f, now: NOW });
    const otra = await subirCliente(env, "zernio:34600000001", { f: z.f, now: NOW });
    expect(otra).toEqual({ estado: "no_corresponde", motivo: "ya está subido a Zoho" });
  });
  it("si ya está en Zoho de otra persona no crea ni escribe nota", async () => {
    await st.set("zoho_escritura", "activo");
    await st.set("bot_zoho_fuente", "Redes sociales");
    const z = zohoFalso({ existente: { id: "800000000000001", dueno: "999" } });
    const r = await subirCliente(env, "zernio:34600000001", { f: z.f, now: NOW });
    expect(r).toMatchObject({ estado: "ya_existe", propio: false });
    expect(z.escrituras()).toHaveLength(0);
  });
  it("un número colombiano nunca se sube", async () => {
    await st.set("zoho_escritura", "activo");
    await st.set("bot_zoho_fuente", "Redes sociales");
    await conversacion("ycloud:573001112233", "573001112233", "ycloud");
    const z = zohoFalso();
    const r = await subirCliente(env, "ycloud:573001112233", { f: z.f, now: NOW });
    expect(r).toEqual({ estado: "no_corresponde", motivo: expect.stringContaining("colombiano") });
    expect(z.escrituras()).toHaveLength(0);
  });
});

describe("pantalla Subir a Zoho", () => {
  it("muestra el interruptor y no rompe sin configuración", async () => {
    const html = await renderSubidas(env, {}, NOW);
    expect(html).toContain("apagado");
    expect(html).toContain("bot_zoho_fuente");
  });
});
