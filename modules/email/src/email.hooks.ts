// What email does when another module says something happened. Loaded by the package entry, so any process that creates or changes
// an order through the API has it (api/tests/hooks.test.ts checks the listener is there once everything is loaded).
import { orderEvent } from '@shopnex/orders'
import { notify } from './notifications'
import { notifySms } from './sms'

// Queues the emails an order event sends, inside the transaction that changed the order; texts the customer too when an
// SMS gateway is plugged in (off by default)
orderEvent.on('email.notifications', async (conn, { shopId, event, load }) => {
  await notify(conn, shopId, event, load)
  await notifySms(conn, shopId, event, load)
})
