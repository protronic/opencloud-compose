<template>
  <div class="imapi-convert ext:flex ext:flex-col ext:gap-4">
    <div v-if="loading" class="ext:flex ext:justify-center ext:py-6">
      <oc-spinner :aria-label="$gettext('Lade Einstellungen')" />
    </div>
    <p v-else-if="loadError" class="imapi-convert-error ext:text-role-error">{{ loadError }}</p>
    <form v-else-if="config" class="ext:flex ext:flex-col ext:gap-4" @submit.prevent="$emit('confirm')">
      <fieldset class="ext:border-0 ext:p-0 ext:m-0">
        <legend class="ext:font-semibold ext:mb-1">{{ $gettext('Formate') }}</legend>
        <div class="imapi-presets ext:grid ext:grid-cols-2 ext:gap-1">
          <oc-checkbox
            v-for="preset in config.presets"
            :key="preset.name"
            v-model="presetState[preset.name]"
            :label="presetLabel(preset)"
          />
        </div>
      </fieldset>

      <fieldset class="ext:border-0 ext:p-0 ext:m-0">
        <legend class="ext:font-semibold ext:mb-1">{{ $gettext('Sprachen') }}</legend>
        <div class="ext:flex ext:gap-4">
          <oc-checkbox
            v-for="language in config.languages"
            :key="language"
            v-model="languageState[language]"
            :label="language"
          />
        </div>
        <p class="ext:text-sm ext:text-role-on-surface-variant ext:mt-1 ext:mb-0">
          {{ $gettext('Ohne Auswahl gilt die Sprache aus dem Dateinamen (z. B. _EN), sonst alle Sprachen.') }}
        </p>
      </fieldset>

      <div class="ext:flex ext:flex-col ext:gap-2">
        <oc-checkbox v-model="applyText" class="imapi-apply-text" :label="$gettext('Bildtext einfügen')" />
        <template v-if="applyText">
          <template v-if="editable">
            <p class="ext:text-sm ext:m-0">
              {{
                editable.artikelnummer
                  ? $gettext('Bildtexte für Artikel %{nr}', { nr: editable.artikelnummer })
                  : $gettext('Bildtexte nur für diese Konvertierung (der Dateiname enthält keine Artikelnummer)')
              }}
            </p>
            <oc-text-input
              v-for="language in config.languages"
              :key="language"
              v-model="texts[language]"
              :class="`imapi-text-${language}`"
              :label="$gettext('Text %{language}', { language })"
            />
            <oc-checkbox
              v-if="editable.artikelnummer"
              v-model="saveTexts"
              class="imapi-save-texts"
              :disabled="!textsChanged"
              :label="$gettext('Geänderte Texte beim Artikel speichern')"
            />
          </template>
          <table v-else class="imapi-files ext:w-full ext:text-sm">
            <thead>
              <tr class="ext:text-left">
                <th>{{ $gettext('Datei') }}</th>
                <th>{{ $gettext('Artikel') }}</th>
                <th>{{ $gettext('Bildtext') }}</th>
              </tr>
            </thead>
            <tbody>
              <tr v-for="description in descriptions" :key="description.fileName">
                <td class="ext:truncate ext:max-w-40">{{ description.fileName }}</td>
                <td>{{ description.artikelnummer ?? '–' }}</td>
                <td>
                  <span v-if="!Object.keys(description.texts).length" class="ext:text-role-on-surface-variant">
                    {{ $gettext('kein Text') }}
                  </span>
                  <span v-for="(text, language) in description.texts" v-else :key="language" class="ext:block">
                    {{ language }}: {{ text }}
                  </span>
                </td>
              </tr>
            </tbody>
          </table>
        </template>
      </div>

      <oc-text-input
        v-model="outputFolder"
        class="imapi-output-folder"
        :label="$gettext('Ausgabeordner')"
        :description-message="
          $gettext('Relativ zum Ordner des Bildes; mit / beginnend ab der Wurzel des Space. Darunter: Sprache/Format/')
        "
      />
    </form>
  </div>
</template>

<script setup lang="ts">
import { computed, onMounted, reactive, ref, watch } from 'vue'
import type { Resource, SpaceResource } from '@opencloud-eu/web-client'
import { eventBus, type Modal, useMessages } from '@opencloud-eu/web-pkg'
import { useGettext } from 'vue3-gettext'
import { type ClientConfig, type ConversionResult, errorMessage, type ImageDescription, type Preset } from './api'
import { useImapiApi } from './context'

const props = defineProps<{
  modal: Modal
  space?: SpaceResource
  resources: Resource[]
}>()
const emit = defineEmits<{
  confirm: []
  'update:confirmDisabled': [value: boolean]
}>()

const { $gettext, $ngettext } = useGettext()
const { showMessage, showErrorMessage } = useMessages()
const api = useImapiApi()

const loading = ref(true)
const loadError = ref('')
const config = ref<ClientConfig>()
const descriptions = ref<ImageDescription[]>([])
const presetState = reactive<Record<string, boolean>>({})
const languageState = reactive<Record<string, boolean>>({})
const applyText = ref(true)
const texts = reactive<Record<string, string>>({})
const storedTexts = ref<Record<string, string>>({})
const saveTexts = ref(true)
const outputFolder = ref('')

/** Texts can be edited when all selected images belong to one article (or it is a single file). */
const editable = computed(() => {
  const numbers = new Set(descriptions.value.map((d) => d.artikelnummer))
  if (descriptions.value.length === 0 || numbers.size !== 1) return undefined
  const [artikelnummer] = numbers
  if (!artikelnummer && descriptions.value.length > 1) return undefined
  return { artikelnummer }
})

const textsChanged = computed(() =>
  (config.value?.languages ?? []).some((l) => (texts[l] ?? '').trim() !== (storedTexts.value[l] ?? ''))
)

const selectedPresets = computed(() => Object.keys(presetState).filter((name) => presetState[name]))

watch(
  [loading, loadError, selectedPresets, outputFolder],
  () =>
    emit(
      'update:confirmDisabled',
      loading.value || !!loadError.value || selectedPresets.value.length === 0 || !outputFolder.value.trim()
    ),
  { immediate: true }
)

const presetLabel = (preset: Preset) => {
  const size = preset.width && preset.height ? `${preset.width}×${preset.height}` : $gettext('Originalgröße')
  return `${preset.name} (${size}, ${preset.format.toUpperCase()})`
}

const spaceIdOf = (resource: Resource) =>
  props.space?.id ?? (resource.fileId ? resource.fileId.split('!')[0] : (resource.storageId ?? ''))

onMounted(async () => {
  try {
    const [loadedConfig, loadedDescriptions] = await Promise.all([
      api.getConfig(),
      api.describe(props.resources.map((r) => r.name))
    ])
    config.value = loadedConfig
    descriptions.value = loadedDescriptions
    loadedConfig.presets.forEach((p) => (presetState[p.name] = p.selected))
    loadedConfig.languages.forEach((l) => (languageState[l] = false))
    outputFolder.value = loadedConfig.defaultOutputFolder
    const stored = loadedDescriptions[0]?.texts ?? {}
    storedTexts.value = stored
    loadedConfig.languages.forEach((l) => (texts[l] = stored[l] ?? ''))
  } catch (error) {
    loadError.value = $gettext('IMApi ist nicht erreichbar: %{error}', { error: errorMessage(error) })
  } finally {
    loading.value = false
  }
})

const summarize = (results: ConversionResult[]) => {
  const created = results.reduce((sum, r) => sum + r.outputs.length, 0)
  const failed = results.filter((r) => r.error)
  if (created > 0) {
    showMessage({
      title: $ngettext('%{count} Bild erzeugt', '%{count} Bilder erzeugt', created, { count: String(created) }),
      desc: $gettext('Ausgabeordner: %{folder}', { folder: outputFolder.value }),
      status: 'success'
    })
  }
  if (failed.length > 0) {
    showErrorMessage({
      title: $ngettext(
        '%{count} Bild konnte nicht konvertiert werden',
        '%{count} Bilder konnten nicht konvertiert werden',
        failed.length,
        { count: String(failed.length) }
      ),
      desc: failed.map((r) => `${r.path.split('/').pop()}: ${r.error}`).join('\n'),
      errors: []
    })
  }
}

const onConfirm = async () => {
  if (!config.value) return
  const languages = config.value.languages.filter((l) => languageState[l])
  const textValues = Object.fromEntries(config.value.languages.map((l) => [l, (texts[l] ?? '').trim()]))
  const artikelnummer = editable.value?.artikelnummer
  try {
    let overrides: Record<string, string> | undefined
    if (applyText.value && editable.value && textsChanged.value) {
      if (artikelnummer && saveTexts.value) await api.saveTexts(artikelnummer, textValues)
      else overrides = textValues
    }
    const results = await api.convert({
      files: props.resources.map((r) => ({ spaceId: spaceIdOf(r), path: r.path })),
      presets: selectedPresets.value,
      languages: languages.length ? languages : undefined,
      applyText: applyText.value,
      texts: overrides,
      outputFolder: outputFolder.value.trim()
    })
    summarize(results)
    eventBus.publish('app.files.list.load')
  } catch (error) {
    showErrorMessage({
      title: $gettext('Konvertierung fehlgeschlagen'),
      desc: errorMessage(error),
      errors: [error as Error]
    })
    // Keeps the dialog open.
    throw error
  }
}

defineExpose({ onConfirm })
</script>
