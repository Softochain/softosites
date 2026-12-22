import { defineModule } from '@shopnex/kit'
import { themes } from './theme.router'
import {
  marketplaceThemes,
  shopSavedSections,
  shopTemplateAssignments,
  shopThemeVersions,
  shopThemes,
} from './theme.schema'

export const themeModule = defineModule({
  name: 'theme',
  dependsOn: ['core', 'db', 'drafts', 'rpc', 'storefront-sdk'],
  tables: { shopThemes, marketplaceThemes, shopThemeVersions, shopTemplateAssignments, shopSavedSections },
  router: themes,
})
