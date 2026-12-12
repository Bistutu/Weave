<script setup lang="ts">
import sprite from './icons.svg?no-inline'

withDefaults(defineProps<{ name: string; size?: number }>(), { size: 18 })
</script>

<template>
  <svg :width="size" :height="size" viewBox="0 0 24 24" fill="none" stroke="currentColor"
    stroke-width="1.65" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true" focusable="false">
    <template v-if="name === 'done'">
      <circle cx="12" cy="12" r="8.7" fill="currentColor" />
      <path d="m8.3 12.1 2.5 2.5 4.8-5.2" stroke="var(--ui-on-brand, #fff)" />
    </template>
    <use v-else :href="sprite + '#' + name" />
  </svg>
</template>
