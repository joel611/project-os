import type { Theme } from "vitepress";
import DefaultTheme from "vitepress/theme-without-fonts";
import "./theme.css";
import Layout from "./Layout.vue";
import Mermaid from "./Mermaid.vue";

export default {
  extends: DefaultTheme,
  Layout,
  enhanceApp({ app }) {
    app.component("Mermaid", Mermaid);
  },
} satisfies Theme;
