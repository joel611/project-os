<script setup lang="ts">
import DefaultTheme from "vitepress/theme-without-fonts";
import Home from "./Home.vue";

const { Layout } = DefaultTheme;
</script>

<template>
  <Layout>
    <template #home-hero-before><Home /></template>
  </Layout>
</template>
