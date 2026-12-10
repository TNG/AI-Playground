<template>
  <TooltipProvider :delay-duration="200">
    <div class="inline-flex items-center">
      <Tooltip>
        <!-- The wrapper carries the tip: a disabled button gets no pointer events. -->
        <TooltipTrigger as-child>
          <span class="inline-flex">
            <button
              type="button"
              role="switch"
              :aria-checked="shownIsOn"
              :aria-label="`Channels: ${shownIsOn ? 'on' : 'off'}`"
              :disabled="shownDisabled"
              class="relative -m-1 inline-flex items-center rounded-md p-1 transition-colors hover:bg-muted disabled:cursor-not-allowed disabled:opacity-40 disabled:hover:bg-transparent"
              @click="channelStore.toggleMaster()"
            >
              <component :is="variantComponent" :is-on="shownIsOn" :count="shownCount" />
            </button>
          </span>
        </TooltipTrigger>
        <TooltipContent side="bottom">{{ masterTitle }}</TooltipContent>
      </Tooltip>
    </div>
  </TooltipProvider>
</template>

<script setup lang="ts">
import { computed, watchEffect } from 'vue'
import VariantA from '@/components/channelsTogglePrototype/VariantA.vue'
import VariantB from '@/components/channelsTogglePrototype/VariantB.vue'
import VariantC from '@/components/channelsTogglePrototype/VariantC.vue'
import VariantD from '@/components/channelsTogglePrototype/VariantD.vue'
import {
  prototypeEffective,
  prototypePreview,
  prototypeVariant,
} from '@/components/channelsTogglePrototype/prototypeState'
import { useChannels } from '@/assets/js/store/channels'
import { useBackendServices } from '@/assets/js/store/backendServices'
import { CHANNELS } from '@/assets/js/store/channels/channelRegistry'
import { Tooltip, TooltipContent, TooltipProvider, TooltipTrigger } from '@/components/ui/tooltip'

const channelStore = useChannels()
const backendServices = useBackendServices()

const isAvailable = computed(() => channelStore.isAvailable)
const isInstalled = computed(
  () => backendServices.info.find((s) => s.serviceName === 'home-agent-backend')?.isSetUp === true,
)

const hasConfiguredChannel = computed(() => channelStore.hasConfiguredChannel)

const isOn = computed(
  () => isAvailable.value && hasConfiguredChannel.value && channelStore.masterEnabled,
)

// While off, count the Channels that turning it on would start.
const channelCount = computed(
  () =>
    CHANNELS.filter((c) =>
      isOn.value
        ? channelStore.channels[c.kind].active
        : channelStore.channelPrefs[c.kind].enabled && channelStore.channelPrefs[c.kind].verified,
    ).length,
)

// PROTOTYPE (throwaway): variant + forced preview state from the dev switcher.
const variantComponent = computed(
  () => ({ A: VariantA, B: VariantB, C: VariantC, D: VariantD })[prototypeVariant.value],
)
const shownIsOn = computed(() => prototypePreview.value?.isOn ?? isOn.value)
const shownCount = computed(() => prototypePreview.value?.count ?? channelCount.value)
const shownDisabled = computed(
  () => prototypePreview.value?.disabled ?? (!isAvailable.value || !hasConfiguredChannel.value),
)
watchEffect(() => {
  prototypeEffective.value = {
    isOn: shownIsOn.value,
    count: shownCount.value,
    disabled: shownDisabled.value,
  }
})

const masterTitle = computed(() => {
  if (!isInstalled.value)
    return 'Channels are not installed. Install them from App Settings → Component Manager.'
  if (!isAvailable.value) return 'The Channels service is starting…'
  if (!hasConfiguredChannel.value)
    return 'No Channel set up yet. Set one up in App Settings → Channels to connect Telegram, Slack or LAN chat.'
  return channelStore.masterEnabled
    ? 'Channels are on: Reachable Sessions can be reached and send Notifications. Click to turn everything off.'
    : 'Channels are off: nothing goes in or out. Click to turn on. Enable individual Channels in App Settings → Channels.'
})
</script>
