/**
 * Applies the stored or system theme before first paint. The pages keep the
 * attribute in sync after hydration.
 */
export const themeScript = `try{var t=localStorage.getItem("theme");document.documentElement.dataset.theme=t==="dark"||(!t&&matchMedia("(prefers-color-scheme: dark)").matches)?"dark":"light"}catch(e){}`;
