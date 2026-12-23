const form = document.querySelector("#connection");
const shared = document.querySelector("#shared");
const status = document.querySelector("#status");
const submit = form.querySelector("button[type=submit]");
const fields = ["server", "identity", "invitation"];
if (matchMedia("(prefers-color-scheme: dark)").matches)
  document.documentElement.dataset.theme = "dark";
function sync() {
  shared.hidden = form.elements.mode.value !== "shared";
  document.querySelector("#server").required = !shared.hidden;
}
form.addEventListener("change", sync);
window.formaDesktop.settings().then((settings) => {
  form.elements.mode.value = settings.mode;
  for (const name of fields)
    document.querySelector("#" + name).value = settings[name] ?? "";
  sync();
});
form.addEventListener("submit", async (event) => {
  event.preventDefault();
  submit.disabled = true;
  status.textContent = "Apertura del workspace…";
  try {
    await window.formaDesktop.start({
      mode: form.elements.mode.value,
      ...Object.fromEntries(
        fields.map((name) => [name, document.querySelector("#" + name).value]),
      ),
    });
  } catch (error) {
    status.textContent = error.message.replace(/^.*Error: /, "");
    submit.disabled = false;
  }
});
