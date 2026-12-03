export async function isolate() {
  if (!isSecureContext || !navigator.serviceWorker)
    throw new Error(
      "Open this site over HTTPS in a browser with service-worker support.",
    );
  const registration = await navigator.serviceWorker.register("./sw.js");
  await navigator.serviceWorker.ready;
  if (crossOriginIsolated) {
    sessionStorage.removeItem("rajesh-isolation-reload");
    return registration;
  }
  if (!navigator.serviceWorker.controller) {
    await new Promise((resolve, reject) => {
      const changed = () => {
        if (!navigator.serviceWorker.controller) return;
        clearTimeout(timer);
        navigator.serviceWorker.removeEventListener(
          "controllerchange",
          changed,
        );
        resolve();
      };
      const timer = setTimeout(() => {
        navigator.serviceWorker.removeEventListener(
          "controllerchange",
          changed,
        );
        reject(
          new Error("Offline worker could not take control. Reload this page."),
        );
      }, 15000);
      navigator.serviceWorker.addEventListener("controllerchange", changed);
      changed();
    });
  }
  if (sessionStorage.getItem("rajesh-isolation-reload"))
    throw new Error(
      "Browser isolation is unavailable. Allow service workers and reload this page; no native inference fallback is used.",
    );
  sessionStorage.setItem("rajesh-isolation-reload", "1");
  location.reload();
  return null;
}
