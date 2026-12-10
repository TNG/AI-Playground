<template>
  <TooltipProvider :delay-duration="200">
    <div class="inline-flex items-center gap-3">
      <span
        class="text-xs font-medium select-none text-foreground"
        style="line-height: 1; vertical-align: middle"
      >
        Channels
      </span>

      <Tooltip>
        <!-- The wrapper carries the tip: a disabled button gets no pointer events. -->
        <TooltipTrigger as-child>
          <span class="inline-flex">
            <button
              type="button"
              role="switch"
              :aria-checked="isOn"
              :aria-label="`Channels: ${isOn ? 'on' : 'off'}`"
              :disabled="!isAvailable || !hasConfiguredChannel"
              class="inline-flex items-center gap-1.5 text-xs font-medium px-2 py-0.5 rounded-full border transition-colors disabled:cursor-not-allowed disabled:opacity-40"
              :class="
                isOn
                  ? 'bg-primary/15 border-primary text-foreground'
                  : 'bg-muted/40 border-border text-muted-foreground hover:bg-muted'
              "
              @click="channelStore.toggleMaster()"
            >
              <span
                class="w-1.5 h-1.5 rounded-full"
                :style="{
                  backgroundColor: isOn ? 'var(--color-primary, #22c55e)' : 'currentColor',
                }"
              />
              <span class="tabular-nums">{{ isOn ? 'On' : 'Off' }}</span>
              <span v-if="isOn && activeCount > 0" class="text-muted-foreground">
                · {{ activeCount }} {{ activeCount === 1 ? 'channel' : 'channels' }}
              </span>
            </button>
          </span>
        </TooltipTrigger>
        <TooltipContent side="bottom">{{ masterTitle }}</TooltipContent>
      </Tooltip>
    </div>
  </TooltipProvider>
</template>

<script setup lang="ts">
import { computed } from 'vue'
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

const activeCount = computed(
  () => CHANNELS.filter((c) => channelStore.channels[c.kind].active).length,
)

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
