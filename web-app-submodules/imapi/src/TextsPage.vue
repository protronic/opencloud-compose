<template>
  <main class="imapi-texts ext:flex ext:flex-col ext:h-full ext:w-full">
    <header
      class="ext:flex ext:flex-wrap ext:items-end ext:gap-3 ext:px-5 ext:py-3 ext:border-b ext:border-role-outline-variant"
    >
      <h1 class="ext:text-xl ext:m-0 ext:flex-1">{{ $gettext('Bildtexte') }}</h1>
      <oc-text-input
        v-model="query"
        class="imapi-search ext:w-64"
        :label="$gettext('Suche nach Artikelnummer oder Text')"
        clear-button-enabled
      />
      <oc-button class="imapi-new" appearance="filled" size="small" :disabled="!!draft" @click="startNew">
        <oc-icon name="add" size="small" />
        {{ $gettext('Neu') }}
      </oc-button>
    </header>

    <div class="ext:flex-1 ext:overflow-y-auto ext:p-5">
      <p class="ext:text-sm ext:text-role-on-surface-variant ext:mt-0 ext:mb-4 ext:max-w-4xl">
        {{
          $gettext(
            'Diese Texte werden beim Konvertieren in die Produktbilder gesetzt (Rechtsklick auf Bilder → „Bilder konvertieren“). Die Zuordnung erfolgt über die Artikelnummer am Anfang des Dateinamens, z. B. 1017000034_1.png.'
          )
        }}
      </p>

      <div v-if="loading" class="ext:flex ext:justify-center ext:py-12">
        <oc-spinner :aria-label="$gettext('Lade Bildtexte')" />
      </div>
      <p v-else-if="loadError" class="imapi-error ext:text-role-error">{{ loadError }}</p>

      <table v-else class="imapi-table ext:w-full ext:border-collapse ext:text-sm">
        <thead>
          <tr class="ext:text-left ext:border-b ext:border-role-outline-variant">
            <th class="ext:py-2 ext:pr-4 ext:w-40">{{ $gettext('Artikelnummer') }}</th>
            <th v-for="language in languages" :key="language" class="ext:py-2 ext:pr-4">{{ language }}</th>
            <th class="ext:py-2 ext:pr-4 ext:w-48">{{ $gettext('Geändert') }}</th>
            <th class="ext:py-2 ext:w-24"></th>
          </tr>
        </thead>
        <tbody>
          <tr v-if="draft" class="imapi-draft ext:border-b ext:border-role-outline-variant ext:align-top">
            <td class="ext:py-2 ext:pr-4">
              <oc-text-input
                v-model="draft.artikelnummer"
                class="imapi-draft-number"
                :label="$gettext('Artikelnummer')"
                :error-message="draftError"
              />
            </td>
            <td v-for="language in languages" :key="language" class="ext:py-2 ext:pr-4">
              <oc-textarea v-model="draft.texts[language]" :class="`imapi-draft-${language}`" :label="language" />
            </td>
            <td></td>
            <td class="ext:py-2">
              <div class="ext:flex ext:flex-col ext:gap-1">
                <oc-button class="imapi-save" appearance="filled" size="small" :disabled="saving" @click="save(draft)">
                  {{ $gettext('Speichern') }}
                </oc-button>
                <oc-button size="small" @click="cancel">{{ $gettext('Abbrechen') }}</oc-button>
              </div>
            </td>
          </tr>

          <tr
            v-for="article in articles"
            :key="article.artikelnummer"
            class="imapi-row ext:border-b ext:border-role-outline-variant ext:align-top"
            :data-artikelnummer="article.artikelnummer"
          >
            <td class="ext:py-2 ext:pr-4 ext:font-mono">{{ article.artikelnummer }}</td>
            <template v-if="editing?.artikelnummer === article.artikelnummer">
              <td v-for="language in languages" :key="language" class="ext:py-2 ext:pr-4">
                <oc-textarea v-model="editing.texts[language]" :class="`imapi-edit-${language}`" :label="language" />
              </td>
              <td></td>
              <td class="ext:py-2">
                <div class="ext:flex ext:flex-col ext:gap-1">
                  <oc-button class="imapi-save" appearance="filled" size="small" :disabled="saving" @click="save(editing)">
                    {{ $gettext('Speichern') }}
                  </oc-button>
                  <oc-button size="small" @click="cancel">{{ $gettext('Abbrechen') }}</oc-button>
                </div>
              </td>
            </template>
            <template v-else>
              <td v-for="language in languages" :key="language" class="ext:py-2 ext:pr-4 ext:whitespace-pre-wrap">
                <span v-if="article.texts[language]">{{ article.texts[language] }}</span>
                <span v-else class="ext:text-role-on-surface-variant">–</span>
              </td>
              <td class="ext:py-2 ext:pr-4 ext:text-role-on-surface-variant">
                <span v-if="article.updatedAt" class="ext:block">{{ formatDate(article.updatedAt) }}</span>
                <span v-if="article.updatedBy" class="ext:block">{{ article.updatedBy }}</span>
              </td>
              <td class="ext:py-2">
                <div class="ext:flex ext:gap-1">
                  <oc-button
                    class="imapi-edit"
                    appearance="raw"
                    size="small"
                    :aria-label="$gettext('Bearbeiten')"
                    :disabled="!!editing || !!draft"
                    @click="startEdit(article)"
                  >
                    <oc-icon name="pencil" size="small" />
                  </oc-button>
                  <oc-button
                    class="imapi-delete"
                    appearance="raw"
                    size="small"
                    :aria-label="$gettext('Löschen')"
                    @click="confirmDelete(article)"
                  >
                    <oc-icon name="delete-bin" size="small" />
                  </oc-button>
                </div>
              </td>
            </template>
          </tr>

          <tr v-if="!articles.length && !draft">
            <td :colspan="languages.length + 3" class="ext:py-8 ext:text-center ext:text-role-on-surface-variant">
              {{ query ? $gettext('Keine Treffer') : $gettext('Noch keine Bildtexte angelegt') }}
            </td>
          </tr>
        </tbody>
      </table>
    </div>
  </main>
</template>

<script setup lang="ts">
import { onMounted, ref, watch } from 'vue'
import { useMessages, useModals } from '@opencloud-eu/web-pkg'
import { useGettext } from 'vue3-gettext'
import { type ArticleTexts, errorMessage } from './api'
import { useImapiApi } from './context'

interface EditState {
  artikelnummer: string
  texts: Record<string, string>
  isNew: boolean
}

const { $gettext, current: currentLanguage } = useGettext()
const { showMessage, showErrorMessage } = useMessages()
const { dispatchModal } = useModals()
const api = useImapiApi()

const loading = ref(true)
const loadError = ref('')
const saving = ref(false)
const languages = ref<string[]>([])
const articles = ref<ArticleTexts[]>([])
const query = ref('')
const editing = ref<EditState>()
const draft = ref<EditState>()
const draftError = ref('')

const load = async () => {
  try {
    articles.value = await api.listTexts(query.value.trim(), 0, 500)
    loadError.value = ''
  } catch (error) {
    loadError.value = $gettext('Bildtexte konnten nicht geladen werden: %{error}', { error: errorMessage(error) })
  }
}

let searchTimer: ReturnType<typeof setTimeout> | undefined
watch(query, () => {
  clearTimeout(searchTimer)
  searchTimer = setTimeout(load, 300)
})

onMounted(async () => {
  try {
    languages.value = (await api.getConfig()).languages
    await load()
  } catch (error) {
    loadError.value = $gettext('IMApi ist nicht erreichbar: %{error}', { error: errorMessage(error) })
  } finally {
    loading.value = false
  }
})

const emptyTexts = () => Object.fromEntries(languages.value.map((l) => [l, '']))

const startNew = () => {
  editing.value = undefined
  draftError.value = ''
  draft.value = { artikelnummer: '', texts: emptyTexts(), isNew: true }
}

const startEdit = (article: ArticleTexts) => {
  draft.value = undefined
  editing.value = { artikelnummer: article.artikelnummer, texts: { ...emptyTexts(), ...article.texts }, isNew: false }
}

const cancel = () => {
  editing.value = undefined
  draft.value = undefined
}

const save = async (state: EditState) => {
  const artikelnummer = state.artikelnummer.trim()
  if (state.isNew) {
    if (!/^\d+$/.test(artikelnummer)) {
      draftError.value = $gettext('Die Artikelnummer besteht nur aus Ziffern')
      return
    }
    if (articles.value.some((a) => a.artikelnummer === artikelnummer)) {
      draftError.value = $gettext('Für diesen Artikel gibt es schon Texte')
      return
    }
  }
  saving.value = true
  try {
    const texts = Object.fromEntries(languages.value.map((l) => [l, (state.texts[l] ?? '').trim()]))
    const saved = await api.saveTexts(artikelnummer, texts)
    const index = articles.value.findIndex((a) => a.artikelnummer === artikelnummer)
    if (Object.keys(saved.texts).length === 0) {
      if (index >= 0) articles.value.splice(index, 1)
    } else if (index >= 0) {
      articles.value.splice(index, 1, saved)
    } else {
      articles.value = [saved, ...articles.value]
    }
    cancel()
    showMessage({ title: $gettext('Bildtexte für %{nr} gespeichert', { nr: artikelnummer }), status: 'success' })
  } catch (error) {
    showErrorMessage({
      title: $gettext('Speichern fehlgeschlagen'),
      desc: errorMessage(error),
      errors: [error as Error]
    })
  } finally {
    saving.value = false
  }
}

const confirmDelete = (article: ArticleTexts) => {
  dispatchModal({
    title: $gettext('Bildtexte von %{nr} löschen?', { nr: article.artikelnummer }),
    message: $gettext('Bereits konvertierte Bilder bleiben unverändert.'),
    confirmText: $gettext('Löschen'),
    onConfirm: async () => {
      try {
        await api.deleteTexts(article.artikelnummer)
        articles.value = articles.value.filter((a) => a.artikelnummer !== article.artikelnummer)
      } catch (error) {
        showErrorMessage({ title: $gettext('Löschen fehlgeschlagen'), desc: errorMessage(error), errors: [error as Error] })
        throw error
      }
    }
  })
}

const formatDate = (value: string) =>
  new Date(value).toLocaleString(currentLanguage || 'de', { dateStyle: 'short', timeStyle: 'short' })
</script>
