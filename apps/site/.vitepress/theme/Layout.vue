<script setup lang="ts">
import DefaultTheme from "vitepress/theme";
import SystemMap from "./SystemMap.vue";
import Scenarios from "./Scenarios.vue";
import CtaBand from "./CtaBand.vue";

const { Layout } = DefaultTheme;
</script>

<template>
  <Layout>
    <template #home-hero-after><SystemMap /><Scenarios /></template>
    <template #home-features-after><CtaBand /></template>
  </Layout>
</template>
