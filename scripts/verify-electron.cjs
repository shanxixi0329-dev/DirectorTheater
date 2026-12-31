'use strict';
const { app } = require('electron');
const fs = require('node:fs');
const path = require('node:path');
fs.mkdirSync(path.resolve(__dirname,'../work/pstack-evidence'),{recursive:true});
const dir = fs.mkdtempSync(path.resolve(__dirname, '../work/pstack-evidence/qa-'));
process.env.DIRECTOR_THEATER_QA_USER_DATA = path.join(dir, 'profile');
console.log(dir);
app.disableHardwareAcceleration();
const errors = [];
setTimeout(() => { console.error('QA timeout'); app.exit(1); }, 35000);
app.once('browser-window-created', (_, win) => {
  win.show = () => {};
  const wc = win.webContents;
  wc.on('console-message', (_, details) => {
    if (details.level === 'error') errors.push(details.message);
  });
  wc.once('did-finish-load', async () => {
    const run = fn => wc.executeJavaScript('(' + fn.toString() + ')(' + JSON.stringify(dir) + ')');
    try {
      await new Promise(resolve => setTimeout(resolve, 1300));
      const result = await run(async parentPath => {
        const wait = () => new Promise(resolve => setTimeout(resolve, 250));
        const click = async selector => {
          const el = document.querySelector(selector);
          if (!el || el.disabled) throw Error(selector + ' missing or disabled');
          el.click();
          await wait();
        };
        await click('[data-action="ux-workspace-settings"]');
        const panes = {};
        for (const tab of ['preferences','shortcuts','remote','updates']) {
          await click('[data-action="settings-tab"][data-tab="' + tab + '"]');
          panes[tab] = document.querySelector('.settings-center-pane').innerText.slice(0,60);
          if (!panes[tab]) throw Error('empty ' + tab);
        }
        await click('[data-action="close-settings"]');
        await click('[data-action="new-project"]');
        if (!document.querySelector('#new-project-title')) throw Error('wizard missing');
        const api = window.directorApi;
        const templates = await api.builtinTemplates();
        if (!Array.isArray(templates)) throw Error("invalid template list");
        const project = await api.createProject({title:'QA项目',parentPath,totalEpisodes:3});
        project.genre = 'QA保存验证';
        await api.saveProject(project);
        await api.flushProjectWrites(project.projectPath);
        const reopened = await api.openProjectFolder(project.projectPath);
        if (reopened.genre !== project.genre) throw Error('reopen failed ' + reopened.genre);
        return { panes, templates:templates.length, genre:reopened.genre };
      });
      console.log(result);
      fs.writeFileSync(path.join(dir,'wizard.png'), (await wc.capturePage()).toPNG());
      if (errors.length) throw Error('renderer errors');
      fs.writeFileSync(path.join(dir,'result.json'), JSON.stringify({ version: require('../package.json').version, ...result },null,2));
      app.exit(0);
    } catch (e) {
      console.error(e,errors,await run(() => document.body.innerText.slice(-300)));
      app.exit(1);
    }
  });
});
require('../src/main.js');
