import { createFileRoute } from '@tanstack/react-router'
import { ShopnexBrand } from '@/components/admin/shopnex-logo'
import { getDemoLogin, getSocialProviders } from '@/lib/session.functions'
import { adminContextQuery } from '@/lib/admin-context'
import { LoginForm } from '@/screens/auth/login-form'

export const Route = createFileRoute('/admin/login')({
  staticData: { standalone: true },
  validateSearch: (
    search: Record<string, unknown>,
  ): { error?: string; next?: string; demo?: boolean; step?: 'two-factor' } => ({
    error: typeof search.error === 'string' ? search.error : undefined,
    // A password sign-in from another page that needs the authenticator code lands here on the second step
    step: search.step === 'two-factor' ? 'two-factor' : undefined,
    next: typeof search.next === 'string' ? search.next : undefined,
    // ?demo prefills the shared demo login on a demo deployment (DEMO_MODE=true)
    demo: search.demo === '' || search.demo === true || search.demo === 'true' || search.demo === 1 ? true : undefined,
  }),
  loaderDeps: ({ search }) => ({ demo: search.demo }),
  loader: async ({ deps, context }) => ({
    providers: await getSocialProviders(),
    openSignup: (await context.queryClient.ensureQueryData(adminContextQuery)).openSignup,
    demoLogin: deps.demo ? await getDemoLogin() : null,
  }),
  // A shared demo link (?demo, only set on a DEMO_MODE deployment) gets a link-preview card; a normal install's login page stays plain
  head: ({ loaderData }) => {
    if (!loaderData?.demoLogin) return {}
    const title = 'SoftoSites by SoftoChain: live demo'
    const description =
      'Try the SoftoSites admin with a shared demo login: products, orders, Bangladesh checkout, landing pages and a visual editor.'
    return {
      meta: [
        { title },
        { name: 'description', content: description },
        { property: 'og:type', content: 'website' },
        { property: 'og:site_name', content: 'SoftoSites by SoftoChain' },
        { property: 'og:title', content: title },
        { property: 'og:description', content: description },
        { property: 'og:image', content: '/pwa/icon-512.png' },
        { name: 'twitter:card', content: 'summary' },
      ],
    }
  },
  component: LoginPage,
})

function LoginPage() {
  const search = Route.useSearch()
  const { providers, demoLogin, openSignup } = Route.useLoaderData()
  return (
    <div className="flex min-h-svh w-full items-center justify-center p-6 md:p-10">
      <div className="w-full max-w-md">
        <ShopnexBrand />
        <LoginForm
          providers={providers}
          error={search.error}
          next={search.next}
          defaults={demoLogin}
          openSignup={openSignup}
          twoFactor={search.step === 'two-factor'}
        />
      </div>
    </div>
  )
}
