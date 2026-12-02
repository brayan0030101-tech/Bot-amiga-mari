/** Cliente antiguo vs cliente de la campaña: el bot ya no se calla desde el segundo mensaje. */
import { describe, it, expect } from "vitest";
import { createTestMiniflare } from "./helpers/miniflareSetup";
import { Db } from "../src/db/client";
import { MessagesRepo } from "../src/db/messages";
import { esConversacionAntigua, contarRespuestasDelBot, MARGEN_RAFAGA_MS } from "../src/lib/clienteAntiguo";

const AHORA = Date.UTC(2026, 11, 2, 12, 0);
const base = { existiaAntes: true, startedAt: AHORA - 3 * 86_400_000, ahora: AHORA, respuestasDelBot: 0 };

describe("esConversacionAntigua", () => {
  it("conversación nueva: se atiende", () => expect(esConversacionAntigua({ ...base, existiaAntes: false })).toBe(false));
  it("existía, el bot nunca contestó y es vieja: chat personal, se calla", () => expect(esConversacionAntigua(base)).toBe(true));
  it("el bot ya le contestó: es un cliente en conversación, se atiende (el fallo de antes)", () => expect(esConversacionAntigua({ ...base, respuestasDelBot: 1 })).toBe(false));
  it("segundo mensaje de una ráfaga reciente aún sin respuesta: se atiende", () => expect(esConversacionAntigua({ ...base, startedAt: AHORA - 20_000 })).toBe(false));
  it("justo pasado el margen de la ráfaga ya cuenta como antigua", () => expect(esConversacionAntigua({ ...base, startedAt: AHORA - MARGEN_RAFAGA_MS - 1 })).toBe(true));
});

describe("contarRespuestasDelBot", () => {
  it("cuenta solo los mensajes del bot, no los del cliente ni los del dueño", async () => {
    const mf = await createTestMiniflare();
    const db = new Db((await mf.getD1Database("DB")) as any);
    await db.run("INSERT INTO conversations (id, channel, channel_user_id, display_name, started_at, last_message_at) VALUES (?,?,?,?,?,?)", ["c1", "zernio", "34600000009", null, AHORA - 86_400_000, AHORA - 1000]);
    const m = new MessagesRepo(db);
    await m.append("c1", "user", "hola");
    await m.append("c1", "owner", "te escribo yo");
    expect(await contarRespuestasDelBot(db, "c1")).toBe(0);
    await m.append("c1", "assistant", "Hola, soy Verónica");
    expect(await contarRespuestasDelBot(db, "c1")).toBe(1);
  });
});
