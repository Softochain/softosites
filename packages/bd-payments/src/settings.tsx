/** @jsxRuntime automatic */
/** @jsxImportSource hono/jsx */
// The settings page of a gateway app, embedded in the ShopNex admin: mode, keys (secrets never shown back) and a
// Test connection button.
import { Badge, Banner, Button, Card, Form, Page, Select, Text, TextField } from '@shopnex/app/ui'
import type { GatewayAdapter, Mode } from './types'

export type SettingsView = {
  adapter: Pick<GatewayAdapter, 'name' | 'description' | 'fields' | 'keysHelp' | 'unverified' | 'refundUnsupported'> & {
    canRefund: boolean
  }
  saved: { mode: Mode; values: Record<string, string>; secrets: string[]; testedAt: string | null } | null
  ready: boolean
}

export function SettingsPage({ adapter, saved, ready }: SettingsView) {
  return (
    <Page
      title={adapter.name}
      subtitle={adapter.description}
      actions={
        <Badge tone={ready ? 'success' : 'warning'}>{ready ? `Taking payments (${saved?.mode})` : 'Not connected'}</Badge>
      }
    >
      {adapter.unverified && (
        <Banner tone="warning" title="Unverified integration">
          {adapter.unverified} Try it in sandbox before switching to live.
        </Banner>
      )}
      {!saved ? (
        <Banner tone="warning" title="Not connected">
          Add your {adapter.name} merchant keys below.
        </Banner>
      ) : (
        <Banner tone={saved.mode === 'live' ? 'success' : 'default'} title={saved.mode === 'live' ? 'Live' : 'Sandbox'}>
          {saved.mode === 'live'
            ? `"${adapter.name}" is offered at checkout and takes real payments.`
            : `"${adapter.name}" is offered at checkout in test mode: no real money moves.`}
          {saved.testedAt && <> Keys last checked {saved.testedAt.slice(0, 16).replace('T', ' ')} UTC.</>}
        </Banner>
      )}
      {!adapter.canRefund && adapter.refundUnsupported && <Text tone="subdued">{adapter.refundUnsupported}</Text>}

      <Card title={saved ? `Change ${adapter.name} keys` : `Connect ${adapter.name}`} description={adapter.keysHelp}>
        <Form action="/api/settings" reload>
          <Select
            label="Mode"
            name="mode"
            value={saved?.mode ?? 'sandbox'}
            options={[
              { value: 'sandbox', label: 'Sandbox (test, no real money)' },
              { value: 'live', label: 'Live' },
            ]}
          />
          {adapter.fields.map((f) =>
            f.secret ? (
              <TextField
                label={f.label}
                name={f.name}
                type="password"
                help={f.help}
                placeholder={saved?.secrets.includes(f.name) ? 'Saved (enter a new value to replace it)' : f.placeholder}
              />
            ) : (
              <TextField label={f.label} name={f.name} help={f.help} value={saved?.values[f.name] ?? ''} placeholder={f.placeholder} />
            ),
          )}
          <div>
            <Button>Save and test</Button>
          </div>
        </Form>
        {saved && (
          <div>
            <Button variant="secondary" action="/api/test">
              Test connection
            </Button>
          </div>
        )}
      </Card>
    </Page>
  )
}
