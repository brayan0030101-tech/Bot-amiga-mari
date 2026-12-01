// member/crm-zoho.local.ts — CRM de Bekai Colombia: «Conexión con Zoho» (solo administrador).
// Muestra si la conexión está lista y deja autorizarla con el código de un solo uso de api-console.zoho.com.
// El Client ID y el Client Secret van como secretos de Cloudflare (nunca por esta página ni por el chat); aquí solo se pega el
// código de un solo uso, que se cambia por la llave de renovación y se guarda en `settings.zoho_refresh_nuevo`.
// Por ahora SOLO LECTURA: ninguna escritura en Zoho sale mientras el ajuste `zoho_escritura` no valga «activo».
import type { Env } from "../src/env";
import { Db } from "../src/db/client";
import { SettingsRepo } from "../src/db/settings";
import { crmLayout } from "./crm-shell.local";
import { esc, ESTILO_CRM } from "./crm.local";
import { ZohoError, duenoZoho, tokenZoho, zohoListo, type FetchFn } from "./crm-zohoapi.local";

/** Cambia el código de un solo uso por la llave de renovación y la guarda. No devuelve la llave. */
export async function conectarConCodigo(env: Env, codigo: string, f: FetchFn = fetch): Promise<{ ok: true } | { ok: false; error: string }> {
  const code = codigo.trim();
  if (!zohoListo(env)) return { ok: false, error: "Faltan el Client ID y el Client Secret de Zoho en los secretos de Cloudflare." };
  if (!/^[A-Za-z0-9._-]{20,200}$/.test(code)) return { ok: false, error: "El código no parece válido: se copia completo desde api-console.zoho.com." };
  const base = (env.ZOHO_ACCOUNTS_URL || "https://accounts.zoho.com").replace(/\/+$/, "");
  const r = await f(`${base}/oauth/v2/token`, { method: "POST", body: new URLSearchParams({ grant_type: "authorization_code", client_id: env.ZOHO_CLIENT_ID!, client_secret: env.ZOHO_CLIENT_SECRET!, code }) });
  const j = (await r.json().catch(() => ({}))) as { refresh_token?: string; error?: string };
  if (!r.ok || !j.refresh_token) return { ok: false, error: `Zoho no aceptó el código (${j.error ?? r.status}). Los códigos duran pocos minutos y sirven una sola vez: genera uno nuevo.` };
  const st = new SettingsRepo(new Db(env.DB));
  await st.set("zoho_refresh_nuevo", j.refresh_token);
  await st.set("zoho_at_exp", "0");
  await st.set("zoho_owner_id", "");
  await st.set("zoho_owner_nombre", "");
  return { ok: true };
}

export async function renderZoho(env: Env, opts: { aviso?: string; error?: string } = {}, f?: FetchFn): Promise<string> {
  const st = new SettingsRepo(new Db(env.DB));
  const escritura = (await st.get("zoho_escritura")) === "activo";
  const tieneApp = zohoListo(env);
  const tieneLlave = !!(((await st.get("zoho_refresh_nuevo")) ?? "").trim() || env.ZOHO_REFRESH_TOKEN);
  let estado = "";
  if (tieneApp && tieneLlave) {
    try {
      await tokenZoho(env, Date.now(), f);
      const d = await duenoZoho(env, f);
      estado = `<span style="color:var(--ok)">● Conectado como ${esc(d.nombre || d.id)}</span>`;
    } catch (e) {
      estado = `<span style="color:var(--bad)">● ${e instanceof ZohoError ? esc(e.message) : "No pude hablar con Zoho."}</span>`;
    }
  } else estado = `<span style="color:var(--dim)">● Sin conectar</span>`;
  const paso = (ok: boolean, t: string) => `<div style="margin:4px 0">${ok ? "✅" : "⬜"} ${t}</div>`;
  const body = `${ESTILO_CRM}
    ${opts.aviso ? `<div class="crm-card" style="padding:10px 14px;margin-bottom:12px;color:var(--ok);font-size:12.5px">${esc(opts.aviso)}</div>` : ""}
    ${opts.error ? `<div class="crm-card" style="padding:10px 14px;margin-bottom:12px;color:var(--bad);font-size:12.5px">${esc(opts.error)}</div>` : ""}
    <div class="crm-card" style="padding:18px 20px;margin-bottom:14px">
      <div style="font-size:13px;font-weight:700;margin-bottom:8px">Estado: ${estado}</div>
      <div style="font-size:12.5px;line-height:1.6">
        ${paso(tieneApp, "Client ID y Client Secret guardados como secretos de Cloudflare")}
        ${paso(tieneLlave, "Conexión autorizada con el código de un solo uso")}
        ${paso(false, `Escritura en Zoho: <b>${escritura ? "ACTIVADA" : "apagada"}</b> (solo se enciende por orden del dueño, tras probar con un caso real)`).replace("⬜", escritura ? "⚠️" : "🔒")}
      </div>
    </div>
    <div class="crm-card" style="padding:18px 20px">
      <div style="font-size:13px;font-weight:700;margin-bottom:6px">Autorizar o renovar la conexión</div>
      <div class="text-dim" style="font-size:12.5px;line-height:1.6;margin-bottom:10px">En api-console.zoho.com, dentro de la app «Self Client», genera un código de un solo uso y pégalo aquí. Dura pocos minutos. El Client ID y el Client Secret nunca se escriben en esta página.</div>
      <form method="POST" action="/crm/zoho/conectar" style="display:flex;gap:8px;flex-wrap:wrap">
        <input name="codigo" autocomplete="off" required placeholder="Código de un solo uso" style="flex:1;min-width:260px;padding:8px 10px">
        <button class="bigbtn" style="font-size:12px;padding:8px 16px" type="submit">Conectar</button>
      </form>
    </div>`;
  return crmLayout({ title: "Conexión con Zoho", activa: "zoho", body, env });
}
