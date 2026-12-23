// Server only. The mail app's one-click unsubscribe (List-Unsubscribe-Post): a POST, never a link a scanner opens.
// Kept out of functions.ts because a plain exported function there is not stripped from the browser bundle, and its
// database import pulled node-postgres (and its Buffer use) into the admin client, which broke hydration.
import { db } from '@shopnex/db'
import { abandonedCartService } from '@shopnex/email'

export async function oneClickUnsubscribe(token: string) {
  const ok = await abandonedCartService.unsubscribe(token, db)
  return new Response(ok ? 'Unsubscribed' : 'Invalid link', { status: ok ? 200 : 400 })
}
