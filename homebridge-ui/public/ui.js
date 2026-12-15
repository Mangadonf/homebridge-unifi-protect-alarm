/* homebridge-unifi-protect-alarm: plugin settings page in the Homebridge UI.
 *
 * Two tabs above the form: "Settings" shows the standard form that Homebridge builds from config.schema.json, "Support" shows the static user guide in
 * index.html. No network request, no server script, no HTML built from strings: this file only toggles what is already in the page.
 */
'use strict';

(() => {
  const TABS = { settings: 'menuSettings', support: 'menuSupport' };

  function paintTabs(active) {
    for (const [name, id] of Object.entries(TABS)) {
      const button = document.getElementById(id);
      if (!button) continue;
      const on = name === active;
      button.classList.toggle('btn-primary', on);
      button.classList.toggle('btn-outline-primary', !on);
      button.setAttribute('aria-pressed', on ? 'true' : 'false');
    }
  }

  function showSettings() {
    paintTabs('settings');
    document.getElementById('pageSupport').hidden = true;
    homebridge.showSchemaForm();
  }

  function showSupport() {
    paintTabs('support');
    homebridge.hideSchemaForm();
    document.getElementById('pageSupport').hidden = false;
  }

  // Installed version under the logo, as plain text (textContent, never parsed as HTML).
  function showVersion() {
    const version = homebridge.plugin && homebridge.plugin.installedVersion;
    const badge = document.getElementById('pluginVersion');
    if (!badge || typeof version !== 'string' || !/^\d+\.\d+\.\d+[\w.+-]*$/.test(version)) return;
    badge.textContent = `v${version}`;
    badge.hidden = false;
  }

  homebridge.addEventListener('ready', () => {
    showVersion();
    document.getElementById(TABS.settings).addEventListener('click', showSettings);
    document.getElementById(TABS.support).addEventListener('click', showSupport);
    document.getElementById('menuWrapper').hidden = false;
    showSettings();
  });
})();
