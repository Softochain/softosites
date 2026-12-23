/** @jsxRuntime automatic */
/** @jsxImportSource hono/jsx */
// The admin page every courier app shows (embedded in the ShopNex admin) and the printable parcel label.
import { Badge, Banner, Button, Card, Checkbox, CopyableCode, Form, Inline, Page, Select, Stack, Text, TextField } from '@shopnex/app/ui'
import { STATUS_LABEL } from './status'
import type { Config } from './service'
import type { Consignment } from './store'
import type { CourierAdapter, CourierStatus, Place } from './types'

export type OrderRow = {
  orderId: string
  orderNumber: number
  name: string
  city: string
  financialStatus: string
  totalCents: number
  consignment: Consignment | null
}

const tone = (s: CourierStatus) =>
  s === 'delivered' ? 'success' : s === 'cancelled' || s === 'returned' || s === 'failed' ? 'critical' : s === 'on_hold' || s === 'returning' ? 'warning' : 'default'

const taka = (cents: number) => `৳${Math.round(cents / 100).toLocaleString('en-US')}`

export function SettingsPage(props: {
  adapter: CourierAdapter
  config: Config
  connection: { connected: boolean; set: Record<string, boolean> }
  stores: Place[]
  storeError: string | null
  webhook: { url: string; secret: string | null } | null
  orders: OrderRow[]
}) {
  const { adapter, config, connection, stores, storeError, webhook, orders } = props
  const blocked = adapter.requiresOptIn && !config.acceptUnverified
  const unbooked = orders.filter((o) => !o.consignment || o.consignment.state === 'failed' || o.consignment.status === 'cancelled')
  return (
    <Page
      title={adapter.name}
      subtitle={`Book ${adapter.name} parcels from your orders and keep their status in step.`}
      actions={
        <Badge tone={connection.connected ? (config.mode === 'live' ? 'success' : 'warning') : 'default'}>
          {connection.connected ? (config.mode === 'live' ? 'Live' : 'Sandbox') : 'Not connected'}
        </Badge>
      }
    >
      {!adapter.verified && (
        <Banner tone="warning" title="Built from third-party documentation">
          {adapter.unverifiedNote ??
            `${adapter.name}'s own API documentation was not available when this was built. Test with a sandbox booking before going live.`}
        </Banner>
      )}

      <Card
        title={connection.connected ? `Change ${adapter.name} credentials` : `Connect ${adapter.name}`}
        description="Stored encrypted in your shop. They are never shown again and never leave the server."
      >
        <Form action="/api/connect" reload>
          {adapter.credentialFields.map((f) => (
            <TextField
              label={f.label}
              name={f.name}
              type={f.secret ? 'password' : 'text'}
              help={f.help}
              placeholder={connection.set[f.name] ? (f.secret ? 'Saved (enter a new one to replace it)' : undefined) : f.placeholder}
            />
          ))}
          <Select
            label="Account"
            name="mode"
            value={config.mode}
            options={[
              { value: 'sandbox', label: 'Sandbox (testing)' },
              { value: 'live', label: 'Live' },
            ]}
            help="Sandbox and live are separate accounts with separate credentials."
          />
          <Inline>
            <Button>{connection.connected ? 'Save and check' : 'Connect'}</Button>
            {connection.connected && (
              <Button
                variant="plain"
                action="/api/disconnect"
                reload
                confirm={{ title: `Disconnect ${adapter.name}?`, message: 'Booked parcels stay as they are.', label: 'Disconnect' }}
              >
                Disconnect
              </Button>
            )}
          </Inline>
        </Form>
      </Card>

      {connection.connected && (
        <Card title="Settings">
          <Form action="/api/settings" reload success="Saved">
            {adapter.capabilities.stores &&
              (storeError ? (
                <Banner tone="critical" title="Couldn't load your pickup stores">
                  {storeError}
                </Banner>
              ) : (
                <Select
                  label="Pickup store"
                  name="storeId"
                  value={config.storeId}
                  options={[{ value: '', label: 'Choose a store…' }, ...stores.map((s) => ({ value: s.id, label: s.name }))]}
                  help={`The ${adapter.name} store the rider collects from.`}
                />
              ))}
            <TextField
              label="Default parcel weight (grams)"
              name="defaultWeightGrams"
              type="number"
              value={config.defaultWeightGrams}
              help="Per item, until products have their own weight."
            />
            <TextField label="Reference prefix" name="referencePrefix" value={config.referencePrefix} help="Your reference on the courier's side is prefix + order number." />
            <Checkbox
              label="Mark cash-on-delivery orders paid when delivered"
              name="markPaidOnDelivery"
              checked={config.markPaidOnDelivery}
            />
            {adapter.requiresOptIn && (
              <Checkbox
                label="I understand this integration is untested"
                name="acceptUnverified"
                checked={config.acceptUnverified}
                help={`${adapter.name}'s API is not publicly documented. Booking stays off until this is ticked.`}
              />
            )}
            <div>
              <Button>Save</Button>
            </div>
          </Form>
        </Card>
      )}

      {connection.connected && webhook && (
        <Card
          title="Status updates"
          description={`${adapter.name} tells your shop when a parcel is picked up, delivered or returned. Without it, the app asks ${adapter.name} every 10 minutes.`}
        >
          <Stack gap={3}>
            <Text size="small">Webhook address</Text>
            <CopyableCode value={webhook.url} />
            {adapter.webhookSecret === 'generated' && webhook.secret && (
              <>
                <Text size="small">Secret to give {adapter.name} with it</Text>
                <CopyableCode value={webhook.secret} />
              </>
            )}
            {adapter.webhookSecret === 'provided' && (
              <Form action="/api/webhook-secret" reload success="Saved">
                <TextField
                  label={`${adapter.name} webhook secret`}
                  name="secret"
                  type="password"
                  placeholder={webhook.secret ? 'Saved (enter a new one to replace it)' : undefined}
                  help={`Shown by ${adapter.name} when you add the webhook address.`}
                />
                <div>
                  <Button>Save secret</Button>
                </div>
              </Form>
            )}
          </Stack>
        </Card>
      )}

      {connection.connected && (
        <Card title="Orders to ship" description="Unfulfilled orders and the parcels booked for them.">
          <Stack gap={3}>
            <Inline justify="between">
              <Text tone="subdued" size="small">
                {orders.length} order{orders.length === 1 ? '' : 's'}
              </Text>
              <Inline>
                <Button variant="secondary" action="/api/sync" reload>
                  Refresh status
                </Button>
                {unbooked.length > 0 && !blocked && (
                  <Button
                    action="/api/book-all"
                    reload
                    confirm={{
                      title: `Book ${unbooked.length} parcel${unbooked.length === 1 ? '' : 's'} with ${adapter.name}?`,
                      message: `${config.mode === 'live' ? 'This books real parcels.' : 'Sandbox: nothing is collected.'}`,
                      label: 'Book all',
                    }}
                  >
                    Book all ({unbooked.length})
                  </Button>
                )}
              </Inline>
            </Inline>
            {orders.length === 0 && <Text tone="subdued">No orders waiting to ship.</Text>}
            {orders.map((o) => (
              <OrderLine row={o} adapter={adapter} blocked={Boolean(blocked)} />
            ))}
          </Stack>
        </Card>
      )}
    </Page>
  )
}

function OrderLine({ row, adapter, blocked }: { row: OrderRow; adapter: CourierAdapter; blocked: boolean }) {
  const c = row.consignment
  const id = encodeURIComponent(row.orderId)
  const open = c && c.state !== 'failed' && c.status !== 'cancelled'
  return (
    <Stack gap={1}>
      <Inline justify="between">
        <div>
          <Text strong>
            #{row.orderNumber} · {row.name}
            {row.city ? ` · ${row.city}` : ''}
          </Text>
          <Text size="small" tone="subdued">
            {c ? `Collect ${taka(c.codAmount * 100)}` : row.financialStatus === 'paid' ? 'Paid' : `Collect ${taka(row.totalCents)}`}
            {c?.trackingCode || c?.consignmentId ? ` · ${c.trackingCode ?? c.consignmentId}` : ''}
          </Text>
        </div>
        <Inline>
          {c && c.state === 'booked' && <Badge tone={tone(c.status)}>{STATUS_LABEL[c.status]}</Badge>}
          {c?.state === 'booking' && <Badge tone="warning">Booking…</Badge>}
          {c?.state === 'failed' && <Badge tone="critical">Failed</Badge>}
          {c?.status === 'cancelled' && c.state === 'booked' && <Badge tone="critical">Cancelled</Badge>}
        </Inline>
      </Inline>
      {c?.error && c.state === 'failed' && (
        <Text size="small" tone="critical">
          {c.error}
        </Text>
      )}
      <Inline>
        {(!c || c.state === 'failed' || c.status === 'cancelled') && !blocked && (
          <Button variant="secondary" action={`/api/orders/${id}/book`} reload>
            Book
          </Button>
        )}
        {c?.state === 'failed' && (
          <Button variant="plain" action={`/api/orders/${id}/reset`} reload>
            Clear
          </Button>
        )}
        {open && c.state === 'booked' && c.labelToken && (
          <Button variant="plain" href={`/label/${c.labelToken}`} external>
            Label
          </Button>
        )}
        {open && c.trackingUrl && (
          <Button variant="plain" href={c.trackingUrl} external>
            Track
          </Button>
        )}
        {open && c.state === 'booked' && c.status === 'booked' && adapter.capabilities.cancel && (
          <Button
            variant="plain"
            action={`/api/orders/${id}/cancel`}
            reload
            confirm={{ title: `Cancel the ${adapter.name} parcel for #${row.orderNumber}?`, label: 'Cancel parcel' }}
          >
            Cancel parcel
          </Button>
        )}
        {open && c.state === 'booked' && !adapter.capabilities.cancel && (
          <Button
            variant="plain"
            action={`/api/orders/${id}/mark-cancelled`}
            reload
            confirm={{
              title: 'Mark as cancelled?',
              message: `${adapter.name}'s API cannot cancel a parcel. Cancel it in the ${adapter.name} merchant portal first; this only records it here.`,
              label: 'Mark cancelled',
            }}
          >
            Mark cancelled
          </Button>
        )}
      </Inline>
    </Stack>
  )
}

/** The printable label: public at an unguessable address, so staff can print it without signing in again */
export function LabelPage({ courier, row }: { courier: string; row: Consignment }) {
  return (
    <html lang="en">
      <head>
        <meta charset="utf-8" />
        <meta name="viewport" content="width=device-width, initial-scale=1" />
        <meta name="robots" content="noindex" />
        <title>
          {courier} label #{row.orderNumber}
        </title>
        <style>
          {`body{font:15px/1.4 system-ui,sans-serif;margin:0;padding:16px;color:#111}
.label{border:2px solid #111;max-width:420px;margin:0 auto;padding:14px}
h1{font-size:18px;margin:0 0 8px;display:flex;justify-content:space-between}
.big{font-size:22px;font-weight:700;letter-spacing:.5px;word-break:break-all}
dl{margin:10px 0 0;display:grid;grid-template-columns:90px 1fr;gap:4px 8px}
dt{color:#555}dd{margin:0}
.cod{font-size:20px;font-weight:700;border-top:2px dashed #111;margin-top:10px;padding-top:8px}
button{margin:16px auto 0;display:block;padding:8px 16px}
@media print{button{display:none}body{padding:0}}`}
        </style>
      </head>
      <body>
        <div class="label">
          <h1>
            <span>{courier}</span>
            <span>Order #{row.orderNumber}</span>
          </h1>
          <div class="big">{row.trackingCode ?? row.consignmentId}</div>
          <dl>
            <dt>Reference</dt>
            <dd>{row.reference}</dd>
            <dt>To</dt>
            <dd>{row.recipientName}</dd>
            <dt>Phone</dt>
            <dd>{row.recipientPhone}</dd>
            <dt>Address</dt>
            <dd>{row.recipientAddress}</dd>
            <dt>Weight</dt>
            <dd>{row.weightKg} kg</dd>
          </dl>
          <div class="cod">{row.codAmount > 0 ? `COLLECT ৳${row.codAmount.toLocaleString('en-US')}` : 'PREPAID: collect nothing'}</div>
        </div>
        <button type="button" onclick="window.print()">
          Print
        </button>
      </body>
    </html>
  )
}
