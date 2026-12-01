// member/crm-subidas.local.ts — CRM de Bekai Colombia: «Subir a Zoho» (solo administrador).
// Lista las conversaciones con ficha y dice si se podrían subir a Zoho; cada una tiene «Ver qué haría» (solo lee Zoho) y «Subir» (escribe, solo si el
// interruptor `zoho_escritura` lo permite). Nada es automático.
import type { Env } from "../src/env";
import { Db } from "../src/db/client";
import { SettingsRepo } from "../src/db/settings";
import { crmLayout } from "./crm-shell.local";
import { esc, ESTILO_CRM } from "./crm.local";
import { armarPlan, configuracionSubida, subirCliente, type ResultadoSubida } from "./crm-zohosubida.local";
import { modoEscritura, zohoListo } from "./crm-zohoapi.local";

export const textoResultado = (r: ResultadoSubida): string =>
  r.estado === "creado" ? (r.leadId.startsWith("(") ? "Se crearía un candidato nuevo en Zoho (no se escribió nada)." : `Subido a Zoho (candidato ${r.leadId}).`)
  : r.estado === "ya_existe" ? `Ya está en Zoho${r.dueno ? ` a nombre de ${r.dueno}` : ""}${r.propio ? "" : ": NO es de esta asesora, no se toca"}.`
  : r.estado === "no_corresponde" ? `No corresponde: ${r.motivo}.`
  : `Error: ${r.motivo}`;

export async function renderSubidas(env: Env, opts: { aviso?: string } = {}, now = Date.now()): Promise<string> {
  const db = new Db(env.DB);
  const modo = await modoEscritura(env);
  const cfg = await configuracionSubida(env);
  const ids = new Set((((await new SettingsRepo(db).get("bot_zoho_ids")) ?? "").split(",").map((x) => x.trim()).filter(Boolean)));
  const convs = await db.all<{ conversation_id: string }>("SELECT conversation_id FROM leads WHERE conversation_id IS NOT NULL GROUP BY conversation_id ORDER BY MAX(created_at) DESC LIMIT 30");
  const filas: string[] = [];
  for (const c of convs) {
    const { plan, motivoNo } = await armarPlan(env, c.conversation_id, now, false);
    const piloto = ids.has(c.conversation_id) ? ` <span style="color:var(--accent-2);font-size:11px">autorizada para el piloto</span>` : "";
    const acciones = plan
      ? `<form method="POST" action="/crm/subidas/ver" style="display:inline"><input type="hidden" name="conv" value="${esc(c.conversation_id)}"><button class="ghostbtn" style="background:none;border:1px solid var(--line);color:var(--muted);padding:5px 10px;font-size:11.5px;cursor:pointer">Ver qué haría</button></form>
         <form method="POST" action="/crm/subidas/subir" style="display:inline" onsubmit="return confirm('¿Subir este cliente a Zoho? Se escribe en el Zoho real.')"><input type="hidden" name="conv" value="${esc(c.conversation_id)}"><button class="bigbtn" style="font-size:11.5px;padding:5px 12px">Subir</button></form>`
      : `<span class="text-dim" style="font-size:12px">${esc(motivoNo ?? "")}</span>`;
    filas.push(`<div class="crm-row" style="grid-template-columns:minmax(160px,1.2fr) 90px minmax(200px,2fr);align-items:center"><span><b style="color:var(--cream)">${esc(plan?.nombre ?? c.conversation_id)}</b>${piloto}</span><span class="text-dim" style="font-size:12px">${esc(plan?.nivel ?? "—")}</span><span>${acciones}</span></div>`);
  }
  const body = `${ESTILO_CRM}
    ${opts.aviso ? `<div class="crm-card" style="padding:10px 14px;margin-bottom:12px;font-size:12.5px">${esc(opts.aviso)}</div>` : ""}
    <div class="crm-card" style="padding:14px 18px;margin-bottom:14px;font-size:12.5px;line-height:1.7">
      <div>Zoho conectado: <b>${zohoListo(env) ? "sí" : "no"}</b> · Interruptor de escritura: <b>${esc(modo)}</b> ${modo === "apagado" ? "(no se escribe nada)" : modo === "piloto" ? "(solo la conversación autorizada)" : ""}</div>
      <div>Configuración de la asesora: ${cfg.faltan.length ? `<span style="color:var(--bad)">falta ${esc(cfg.faltan.join(", "))}</span>` : `<span style="color:var(--ok)">completa</span>`}</div>
      <div class="text-dim">Nada se sube solo. «Ver qué haría» solo lee Zoho; «Subir» crea el candidato y su nota, y únicamente si el interruptor lo permite.</div>
    </div>
    <div class="crm-card"><div class="crm-row crm-head" style="grid-template-columns:minmax(160px,1.2fr) 90px minmax(200px,2fr)"><span>Cliente</span><span>Nivel</span><span>Acción</span></div>
      ${filas.join("") || `<div style="padding:30px;text-align:center;color:var(--dim)">Todavía no hay clientes con ficha.</div>`}</div>`;
  return crmLayout({ title: "Subir a Zoho", activa: "subidas", body, env });
}

export { subirCliente };
