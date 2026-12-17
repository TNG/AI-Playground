<template>
  <SettingsTabLayout :no-session-actions="!offersSessionActions">
    <PresetVariantPicker @update:variant="changeVariant" />
    <p v-if="isSttPreset" class="text-sm text-muted-foreground">
      {{ languages.AUDIO_STT_NO_ATTRIBUTES }}
    </p>
    <SessionFolderList />
  </SettingsTabLayout>
</template>

<script setup lang="ts">
import { computed } from 'vue'
import { useI18N } from '@/assets/js/store/i18n'
import PresetVariantPicker from '@/components/PresetVariantPicker.vue'
import SessionFolderList from '@/components/SessionFolderList.vue'
import SettingsTabLayout from '@/components/SettingsTabLayout.vue'
import { useActiveAudioPreset } from '@/assets/js/activeAudioPreset'
import { audioOffersSessionActions } from '@/lib/audioSessionSettings'
import { usePresets } from '@/assets/js/store/presets'
import { usePresetPicker } from '@/assets/js/presetPicker'

const languages = useI18N().state
const { isSttPreset } = useActiveAudioPreset()
const presets = usePresets()
const offersSessionActions = computed(() =>
  audioOffersSessionActions(presets.activePresetWithVariant),
)
const { changeVariant } = usePresetPicker({})
</script>
