import { computed, onBeforeUnmount, onMounted, ref, watch } from 'vue'
import type { Ref } from 'vue'
import type { Preferences } from './preferences.ts'

export function useMediaQuery(query: string) {
  const media = matchMedia(query)
  const matches = ref(media.matches)
  function sync(event: MediaQueryListEvent) { matches.value = event.matches }
  onMounted(() => media.addEventListener('change', sync))
  onBeforeUnmount(() => media.removeEventListener('change', sync))
  return matches
}

export function useMotionPreference(preferences: Ref<Preferences>) {
  const systemReduced = useMediaQuery('(prefers-reduced-motion: reduce)')
  const motion = computed(() => systemReduced.value ? 'reduced' : preferences.value.motion)
  watch(motion, mode => {
    if (typeof document !== 'undefined') document.documentElement.dataset.motion = mode
  }, { immediate: true })
  return { motion, systemReduced }
}
