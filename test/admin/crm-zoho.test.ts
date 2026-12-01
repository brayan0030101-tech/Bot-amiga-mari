/** Conexión de solo lectura con Zoho: token, dueño, filtros de texto, canje del código y la página de administración. */
import { describe, it, expect, beforeEach } from "vitest";
import { createTestMiniflare } from "../helpers/miniflareSetup";
import { Db } from "../../src/db/client";
import { SettingsRepo } from "../../src/db/settings";
import { sinBot, enPrimeraPersona, tokenZoho, duenoZoho, zohoListo, exigirDeLaAsesora, OtraAsesoraError, olvidarDuenos } from "../../member/crm-zohoapi.local";
import { conectarConCodigo, renderZoho } from "../../member/crm-zoho.local";
import type { Env } from "../../src/env";

let env: Env;
let st: SettingsRepo;
const json = (o: unknown, status = 200) => new Response(JSON.stringify(o), { status });

beforeEach(async () => {
  const mf = await createTestMiniflare();
  const d1 = (await mf.getD1Database("DB")) as any;
  st = new SettingsRepo(new Db(d1));
  olvidarDuenos();
  env = { DB: d1, BUSINESS_NAME: "Bekai Colombia", ZOHO_CLIENT_ID: "cid", ZOHO_CLIENT_SECRET: "csec" } as unknown as Env;
});

describe("zohoListo y token", () => {
  it("sin Client ID/Secret no está listo", () => {
    expect(zohoListo({} as Env)).toBe(false);
    expect(zohoListo(env)).toBe(true);
  });
  it("sin llave de renovación dice qué falta y no llama a Zoho", async () => {
    let llamadas = 0;
    await expect(tokenZoho(env, Date.now(), async () => (llamadas++, json({})))).rejects.toThrow(/autorizar/i);
    expect(llamadas).toBe(0);
  });
  it("con llave pide el token una vez y lo reutiliza", async () => {
    await st.set("zoho_refresh_nuevo", "llave-de-prueba");
    let llamadas = 0;
    const f = async () => (llamadas++, json({ access_token: "tok", expires_in: 3600 }));
    expect(await tokenZoho(env, 1_000, f)).toBe("tok");
    expect(await tokenZoho(env, 2_000, f)).toBe("tok");
    expect(llamadas).toBe(1);
  });
});

describe("filtros de texto de lo que se escribe en Zoho", () => {
  it("quita la palabra bot", () => {
    expect(sinBot("Lo dejó el bot")).not.toMatch(/\bbot\b/i);
    expect(sinBot("Notas del bot")).toBe("Notas de la conversación");
  });
  it("pasa a primera persona y respeta lo citado", () => {
    expect(enPrimeraPersona("El equipo comercial le enviará los proyectos")).toBe("Le enviaré los proyectos");
    expect(enPrimeraPersona("El equipo tiene que llamar")).toBe("Tengo que llamar");
    expect(enPrimeraPersona("Dijo «el equipo le enviará»")).toContain("«el equipo le enviará»");
  });
});

describe("solo se escribe en candidatos de la propia asesora", () => {
  const f = (dueno: string) => async (url: string) =>
    url.includes("/users") ? json({ users: [{ id: "111", full_name: "Asesora Uno" }] }) : json({ data: [{ Owner: { id: dueno, name: "Otra Persona" } }] });
  it("deja pasar un candidato propio", async () => {
    await st.set("zoho_refresh_nuevo", "x");
    await st.set("zoho_at", "t");
    await st.set("zoho_at_exp", String(Date.now() + 3_600_000));
    await expect(exigirDeLaAsesora(env, "123456", f("111") as never)).resolves.toBeUndefined();
  });
  it("rechaza uno de otra asesora", async () => {
    await st.set("zoho_refresh_nuevo", "x");
    await st.set("zoho_at", "t");
    await st.set("zoho_at_exp", String(Date.now() + 3_600_000));
    await expect(exigirDeLaAsesora(env, "123457", f("999") as never)).rejects.toBeInstanceOf(OtraAsesoraError);
  });
  it("el dueño es quien autorizó la conexión", async () => {
    await st.set("zoho_refresh_nuevo", "x");
    await st.set("zoho_at", "t");
    await st.set("zoho_at_exp", String(Date.now() + 3_600_000));
    expect((await duenoZoho(env, f("1") as never)).id).toBe("111");
  });
});

describe("conexión con el código de un solo uso", () => {
  it("rechaza un código con forma rara sin llamar a Zoho", async () => {
    let n = 0;
    const r = await conectarConCodigo(env, "corto", async () => (n++, json({})));
    expect(r.ok).toBe(false);
    expect(n).toBe(0);
  });
  it("guarda la llave y no la muestra en la página", async () => {
    const r = await conectarConCodigo(env, "1000.abcdefabcdefabcdefabcdef.abcdefabcdefabcdefabcdef", async () => json({ refresh_token: "LLAVE-SECRETA-123" }));
    expect(r.ok).toBe(true);
    expect(await st.get("zoho_refresh_nuevo")).toBe("LLAVE-SECRETA-123");
    const html = await renderZoho(env, {}, async (u: string) => (u.includes("/users") ? json({ users: [{ id: "1", full_name: "Asesora Uno" }] }) : json({ access_token: "tok", expires_in: 3600 })));
    expect(html).toContain("Conectado como Asesora Uno");
    expect(html).not.toContain("LLAVE-SECRETA-123");
    expect(html).toContain("apagada");
  });
  it("si Zoho rechaza el código lo dice", async () => {
    const r = await conectarConCodigo(env, "1000.abcdefabcdefabcdefabcdef.abcdefabcdefabcdefabcdef", async () => json({ error: "invalid_code" }, 400));
    expect(r).toEqual({ ok: false, error: expect.stringContaining("invalid_code") });
    expect(await st.get("zoho_refresh_nuevo")).toBeFalsy();
  });
});
