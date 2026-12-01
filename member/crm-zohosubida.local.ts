// member/crm-zohosubida.local.ts — Subir UN cliente de la conversación a Zoho (como candidato), a mano y con el interruptor en piloto.
// Qué hace: busca si el cliente ya está en Zoho (por correo y teléfono); si no está, lo crea, deja la nota en primera persona (sin la palabra «bot») y
// marca la conversación. Si ya está a nombre de otra persona, no toca nada. NO crea tareas ni cambia estados (faltan las reglas de la asesora).
// Interruptor: ajuste `zoho_escritura` = apagado | piloto | activo. En «piloto» solo las conversaciones de `bot_zoho_ids` (separadas por coma).
// Cada pasada sube como máximo una; no hay subida automática (eso se decide después de la prueba con un caso real).
// Valores que dependen del Zoho de la asesora (se guardan como ajustes; sin ellos NO se sube): `bot_zoho_fuente` (Lead_Source), `bot_zoho_estado` (Lead_Status,
// opcional), `bot_zoho_campos_extra` (JSON con más campos de texto, opcional).
import type { Env } from "../src/env";
import { Db } from "../src/db/client";
import { SettingsRepo } from "../src/db/settings";
import { armarLeads, evaluarCalificacion, type LeadResumen } from "../src/followup/resumenDia";
import { esColombianoEnZernio, esNumeroColombiano } from "../src/lib/colombia";
import { nombreCanal } from "../src/lib/canal";
import { buscarCandidato, crearCandidato, crearNota, duenoDeCandidato, duenoZoho, modoEscritura, OtraAsesoraError, ZohoError, zohoListo, type FetchFn } from "./crm-zohoapi.local";

const sinTildes = (t: string) => t.normalize("NFD").replace(/[̀-ͯ]/g, "").toLowerCase();
const BASE_PREGUNTAS = ["ciudadResidencia", "ciudadCompra", "entregaInmediataOFutura", "ahorroDisponible", "capacidadMensual", "tipoEmpleo", "ingresosMensuales"];

export interface PlanSubida {
  convId: string;
  nombre: string;
  telefono: string;
  correo: string;
  nivel: "caliente" | "tibio" | "frio";
  datos: Record<string, unknown>;
  nota: string;
}

function partirNombre(nombre: string): { first: string; last: string } {
  const p = nombre.trim().split(/\s+/).filter(Boolean);
  if (p.length <= 1) return { first: "", last: p[0] ?? "Sin apellido" };
  const mitad = p.length >= 4 ? 2 : 1;
  return { first: p.slice(0, mitad).join(" "), last: p.slice(mitad).join(" ") };
}

/** Las notas guardadas se repiten en cada guardado: se dejan las frases distintas y en poco espacio. */
export function resumirNotas(notas: string): string {
  const vistos = new Set<string>();
  const out: string[] = [];
  for (const parte of notas.split(/\s*\|\s*|\n/)) {
    for (const frase of parte.split(/(?<=\.)\s+/)) {
      const f = frase.replace(/^Autorizo el registro de datos: s[ií] \([^)]*\)\.?\s*/i, "").trim();
      const k = sinTildes(f);
      if (f.length < 4 || vistos.has(k)) continue;
      vistos.add(k);
      out.push(f);
    }
  }
  return out.join(" ").slice(0, 600);
}

const ETIQUETA_PREGUNTA: Record<string, string> = { ciudadResidencia: "dónde vive", ciudadCompra: "dónde quiere comprar", entregaInmediataOFutura: "entrega inmediata o futura", ahorroDisponible: "ahorro", capacidadMensual: "cuánto puede pagar al mes", tipoEmpleo: "tipo de trabajo", ingresosMensuales: "ingresos" };

export function armarNota(l: LeadResumen, ultimoMensaje: string, canal: string, hoy: string, faltan: string[] = []): string {
  const m = l.ficha.metadata;
  const linea = (k: string, v?: string) => (v ? `${k}: ${v}` : "");
  return [
    `Registré al cliente el ${hoy} (llegó por ${canal}).`,
    faltan.length ? `Prospección incompleta: faltan ${faltan.map((k) => ETIQUETA_PREGUNTA[k] ?? k).join(", ")}.` : "",
    linea("Quiere comprar en", m.ciudadCompra), linea("Vive en", m.ciudadResidencia), linea("Para", m.motivoCompra), linea("Entrega", m.entregaInmediataOFutura),
    linea("Ahorro", m.ahorroDisponible), linea("Puede destinar al mes", m.capacidadMensual), linea("Trabajo", m.tipoEmpleo), linea("Ingresos", m.ingresosMensuales),
    linea("Situación de residencia", m.situacionResidencia), linea("Reportado en Datacrédito", m.reportadoDatacredito), linea("¿Puede quitar el reporte?", m.puedeQuitarReporte),
    linea("Compra", m.compraSoloOAcompanado), linea("Notas de la conversación", resumirNotas(l.ficha.notas)),
    ultimoMensaje ? `Su último mensaje: «${ultimoMensaje.replace(/\s+/g, " ").slice(0, 160)}»` : "",
  ].filter(Boolean).join("\n");
}

const ymd = (ms: number): string => new Intl.DateTimeFormat("en-CA", { timeZone: "Europe/Madrid", year: "numeric", month: "2-digit", day: "2-digit" }).format(new Date(ms));

/** Ajustes propios de la asesora; devuelve qué falta para poder subir. */
export async function configuracionSubida(env: Env): Promise<{ fuente: string; estado: string; extra: Record<string, string>; faltan: string[] }> {
  const st = new SettingsRepo(new Db(env.DB));
  const fuente = ((await st.get("bot_zoho_fuente")) ?? "").trim();
  const estado = ((await st.get("bot_zoho_estado")) ?? "").trim();
  let extra: Record<string, string> = {};
  try {
    const j = JSON.parse((await st.get("bot_zoho_campos_extra")) ?? "{}") as Record<string, unknown>;
    for (const [k, v] of Object.entries(j)) if (/^[A-Za-z0-9_]{1,60}$/.test(k) && typeof v === "string" && v.length <= 200) extra[k] = v;
  } catch { extra = {}; }
  return { fuente, estado, extra, faltan: fuente ? [] : ["bot_zoho_fuente (el valor de «Fuente del candidato» que quiere la asesora)"] };
}

export async function armarPlan(env: Env, convId: string, now: number, manual = true): Promise<{ plan?: PlanSubida; motivoNo?: string }> {
  const db = new Db(env.DB);
  const conv = await db.first<{ id: string; channel: string; channel_user_id: string; display_name: string | null; last_message_at: number; metadata: string | null }>(
    "SELECT id, channel, channel_user_id, display_name, last_message_at, metadata FROM conversations WHERE id = ?", [convId]);
  if (!conv) return { motivoNo: "la conversación no existe" };
  const ctx = await db.first<{ platform: string | null }>("SELECT platform FROM zernio_ctx WHERE channel_user_id = ?", [conv.channel_user_id]).catch(() => null);
  if (conv.channel === "zernio" ? esColombianoEnZernio(conv.channel_user_id, ctx?.platform) : esNumeroColombiano(conv.channel_user_id)) return { motivoNo: "número colombiano (regla fija)" };
  let meta: Record<string, unknown> = {};
  try { meta = conv.metadata ? JSON.parse(conv.metadata) : {}; } catch { /* sin metadatos */ }
  if (meta.bot_zoho_id) return { motivoNo: "ya está subido a Zoho" };
  if (["perdido", "cerrado"].includes(String(meta.crm_etapa ?? "")) || meta.crm_descarte) return { motivoNo: "perdido o descartado" };
  const rows = await db.all<{ conversation_id: string | null; name: string | null; contact: string | null; notes: string | null; metadata: string | null; intent: string | null }>(
    "SELECT conversation_id, name, contact, notes, metadata, intent FROM leads WHERE conversation_id = ? ORDER BY created_at ASC", [convId]);
  const [lead] = armarLeads([conv], rows.filter((r) => !(r.intent ?? "").startsWith("Cita ·")));
  if (!lead) return { motivoNo: "todavía no hay ficha del cliente" };
  const cal = evaluarCalificacion(lead.ficha.metadata);
  const faltan = cal.faltan.filter((k) => BASE_PREGUNTAS.includes(k));
  if (!manual && lead.prioridad.nivel === "frio") return { motivoNo: "cliente frío: no se sube" };
  if (!lead.telefono) return { motivoNo: "no hay teléfono: sin número no se puede hacer seguimiento" };
  const cfg = await configuracionSubida(env);
  const nom = partirNombre(lead.nombre);
  const datos: Record<string, unknown> = {
    First_Name: nom.first || undefined,
    Last_Name: nom.last,
    Email: lead.correo ? lead.correo.split(",")[0].trim() : undefined,
    Mobile: lead.telefono,
    Lead_Source: cfg.fuente || undefined,
    Lead_Status: cfg.estado || undefined,
    ...cfg.extra,
  };
  for (const k of Object.keys(datos)) if (datos[k] === undefined) delete datos[k];
  const ult = await db.first<{ content: string }>("SELECT content FROM messages WHERE conversation_id = ? AND role = 'user' ORDER BY created_at DESC LIMIT 1", [convId]);
  const canal = nombreCanal(conv.channel, conv.channel_user_id, ctx?.platform);
  return { plan: { convId, nombre: lead.nombre, telefono: lead.telefono, correo: lead.correo, nivel: lead.prioridad.nivel, datos, nota: armarNota(lead, ult?.content ?? "", canal, ymd(now), faltan) } };
}

export type ResultadoSubida =
  | { estado: "creado"; leadId: string }
  | { estado: "ya_existe"; leadId: string; dueno: string; propio: boolean }
  | { estado: "no_corresponde"; motivo: string }
  | { estado: "error"; motivo: string };

async function marcar(db: Db, convId: string, valor: string): Promise<void> {
  await db.run("UPDATE conversations SET metadata = json_set(COALESCE(metadata, '{}'), '$.bot_zoho_id', ?) WHERE id = ?", [valor, convId]);
}

/** Sube UN cliente. Con `soloVer` no escribe nada: solo dice qué haría (busca en Zoho, que es lectura). */
export async function subirCliente(env: Env, convId: string, opts: { soloVer?: boolean; f?: FetchFn; now?: number } = {}): Promise<ResultadoSubida> {
  const f = opts.f ?? fetch;
  const now = opts.now ?? Date.now();
  const db = new Db(env.DB);
  if (!zohoListo(env)) return { estado: "no_corresponde", motivo: "Zoho no está conectado" };
  const { plan, motivoNo } = await armarPlan(env, convId, now);
  if (!plan) return { estado: "no_corresponde", motivo: motivoNo ?? "no corresponde" };
  try {
    const hallado = await buscarCandidato(env, { correos: plan.correo ? plan.correo.split(",") : [], telefono: plan.telefono }, f, now);
    if (hallado) {
      const yo = await duenoZoho(env, f, now);
      const d = await duenoDeCandidato(env, hallado.id, f, now);
      return { estado: "ya_existe", leadId: hallado.id, dueno: d?.nombre ?? "", propio: !d || d.id === yo.id };
    }
    if (opts.soloVer) return { estado: "creado", leadId: "(se crearía)" };
    const cfg = await configuracionSubida(env);
    if (cfg.faltan.length) return { estado: "no_corresponde", motivo: `falta configurar: ${cfg.faltan.join(", ")}` };
    const modo = await modoEscritura(env);
    if (modo === "apagado") return { estado: "no_corresponde", motivo: "la escritura en Zoho está apagada" };
    if (modo === "piloto") {
      const ids = (((await new SettingsRepo(db).get("bot_zoho_ids")) ?? "").split(",").map((x) => x.trim()).filter(Boolean));
      if (!ids.includes(convId)) return { estado: "no_corresponde", motivo: "en piloto solo se sube la conversación autorizada" };
    }
    const leadId = await crearCandidato(env, plan.datos, f, now);
    await marcar(db, convId, leadId);
    await crearNota(env, leadId, plan.nota, f, now).catch((e) => console.error("[zohosubida] nota", e));
    return { estado: "creado", leadId };
  } catch (e) {
    if (e instanceof OtraAsesoraError) return { estado: "no_corresponde", motivo: e.message };
    return { estado: "error", motivo: e instanceof ZohoError ? e.message : "No pude hablar con Zoho." };
  }
}
