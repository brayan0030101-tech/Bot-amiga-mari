/**
 * ¿Es un chat personal anterior al bot (hay que callarse) o un cliente de la campaña en plena conversación (hay que atenderlo)?
 *
 * Antes se decidía solo por «la conversación ya existía», y eso silenciaba a TODO cliente desde su segundo mensaje: el bot contestaba una sola vez y se callaba.
 * Ahora una conversación es «antigua» solo si cumple las tres cosas a la vez:
 *   1. ya existía antes de este mensaje;
 *   2. el bot nunca ha contestado en ella (si ya contestó, es un cliente que estamos atendiendo);
 *   3. empezó hace más de unos minutos (si no, es el segundo mensaje de una ráfaga mientras el bot espera juntar los mensajes y todavía no ha contestado).
 */
import type { Db } from "../db/client";

/** Margen para la ráfaga de mensajes: mayor que el buffer del bot (15 s) con holgura de sobra. */
export const MARGEN_RAFAGA_MS = 10 * 60_000;

export function esConversacionAntigua(a: { existiaAntes: boolean; startedAt: number; ahora: number; respuestasDelBot: number }): boolean {
  if (!a.existiaAntes) return false;
  if (a.respuestasDelBot > 0) return false;
  return a.ahora - a.startedAt > MARGEN_RAFAGA_MS;
}

export async function contarRespuestasDelBot(db: Db, convId: string): Promise<number> {
  const r = await db.first<{ n: number }>("SELECT COUNT(*) AS n FROM messages WHERE conversation_id = ? AND role = 'assistant'", [convId]);
  return r?.n ?? 0;
}
