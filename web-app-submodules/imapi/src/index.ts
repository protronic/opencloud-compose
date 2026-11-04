import '@opencloud-eu/extension-sdk/tailwind.css'
import {
  type ActionExtension,
  type AppMenuItemExtension,
  type ApplicationInformation,
  type FileAction,
  defineWebApplication,
  useClientService,
  useConfigStore,
  useModals,
  useResourcesStore,
  useUserStore
} from '@opencloud-eu/web-pkg'
import { urlJoin } from '@opencloud-eu/web-client'
import { computed } from 'vue'
import { useGettext } from 'vue3-gettext'
import { ImapiApi, IMAGE_EXTENSIONS } from './api'
import { imapi } from './context'
import ConvertModal from './ConvertModal.vue'
import TextsPage from './TextsPage.vue'

const applicationId = 'imapi'

export default defineWebApplication({
  setup({ applicationConfig }) {
    const { $gettext, $ngettext } = useGettext()
    const clientService = useClientService()
    const configStore = useConfigStore()
    const resourcesStore = useResourcesStore()
    const userStore = useUserStore()
    const { dispatchModal } = useModals()

    // The backend sits behind the OpenCloud proxy (route /imapi/); apps.yaml can point
    // elsewhere: imapi: { config: { backendUrl: https://... } }
    const backendUrl = (applicationConfig?.backendUrl as string | undefined) || urlJoin(configStore.serverUrl, 'imapi')
    imapi.api = new ImapiApi(clientService.httpAuthenticated, backendUrl)

    const isImage = (resource: { isFolder?: boolean; extension?: string; mimeType?: string }) =>
      !resource.isFolder &&
      (IMAGE_EXTENSIONS.includes((resource.extension ?? '').toLowerCase()) ||
        (resource.mimeType ?? '').startsWith('image/'))

    const convertAction = computed<FileAction>(() => ({
      name: 'imapi-convert',
      icon: 'image-edit',
      category: 'secondary',
      label: ({ resources }) =>
        $ngettext('Bild konvertieren', 'Bilder konvertieren', resources?.length ?? 1),
      isVisible: ({ resources }) => {
        if (!resources?.length || !resources.every(isImage)) return false
        // The converted images are written next to the originals.
        const folder = resourcesStore.currentFolder
        return !folder || !folder.canUpload || folder.canUpload({ user: userStore.user })
      },
      handler: ({ space, resources }) => {
        if (!resources?.length) return
        dispatchModal({
          title: $ngettext(
            '%{count} Bild konvertieren',
            '%{count} Bilder konvertieren',
            resources.length,
            { count: String(resources.length) }
          ),
          confirmText: $gettext('Konvertieren'),
          customComponent: ConvertModal,
          customComponentAttrs: () => ({ space, resources })
        })
      },
      class: 'oc-files-actions-imapi-convert'
    }))

    const extensions = computed(() => {
      const list: (ActionExtension | AppMenuItemExtension)[] = [
        {
          id: 'com.protronic.imapi.convert',
          type: 'action',
          extensionPointIds: ['global.files.context-actions', 'global.files.batch-actions'],
          action: convertAction.value
        }
      ]
      if (userStore.user) {
        list.push({
          id: `app.${applicationId}.menuItem`,
          type: 'appMenuItem',
          label: () => $gettext('Bildtexte'),
          icon: 'image-edit',
          path: urlJoin(applicationId),
          color: '#2b8a3e'
        })
      }
      return list
    })

    const routes = [
      {
        name: `${applicationId}-texts`,
        path: '/',
        component: TextsPage,
        meta: {
          authContext: 'user',
          title: $gettext('Bildtexte'),
          patchCleanPath: true
        }
      }
    ]

    const appInfo: ApplicationInformation = {
      id: applicationId,
      name: $gettext('Bildtexte'),
      icon: 'image-edit',
      color: '#2b8a3e'
    }

    return { appInfo, routes, extensions }
  }
})
