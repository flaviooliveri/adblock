const statusEl = document.querySelector("#status");
const detailEl = document.querySelector("#detail");

async function showLocalStatus(): Promise<void> {
  if (!(statusEl instanceof HTMLElement) || !(detailEl instanceof HTMLElement)) {
    return;
  }

  try {
    const rulesets = await chrome.declarativeNetRequest.getEnabledRulesets();
    const available = await chrome.declarativeNetRequest.getAvailableStaticRuleCount();
    statusEl.textContent =
      rulesets.length > 0
        ? "On. Chrome is applying the rules packaged with this extension."
        : "No local ruleset is enabled.";
    const names = rulesets.length > 0 ? rulesets.join(", ") : "none";
    detailEl.textContent = `Enabled rulesets: ${names}. Further static rules this browser can still enable: ${available}.`;
  } catch {
    statusEl.textContent = "Could not read local rule state.";
    detailEl.textContent = "";
  }
}

void showLocalStatus();
