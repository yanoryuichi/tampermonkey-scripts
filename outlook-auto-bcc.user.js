// ==UserScript==
// @name         Outlook 自動BCC
// @namespace    https://outlook.live.com/
// @version      1.1
// @description  Outlook.com（Web版）で新規作成・返信・転送を開いたとき、BCCに指定アドレスを自動で追加する
// @match        https://outlook.live.com/*
// @match        https://outlook.office.com/*
// @match        https://outlook.office365.com/*
// @grant        GM_getValue
// @grant        GM_setValue
// @grant        GM_registerMenuCommand
// @run-at       document-idle
// ==/UserScript==

(function () {
  'use strict';

  // ===== 設定（BCCアドレスはTampermonkeyメニューの「BCCアドレスを設定」で管理） =====
  const STORAGE_KEY = 'bccAddresses';
  const DEBUG = true; // DevToolsのコンソールに [AutoBCC] ログを出す
  // =====================================================================================

  const getAddresses = () => {
    const v = GM_getValue(STORAGE_KEY, []);
    return (Array.isArray(v) ? v : String(v).split(',')).map((s) => s.trim()).filter(Boolean);
  };

  GM_registerMenuCommand('BCCアドレスを設定', () => {
    const input = prompt('BCCに追加するアドレス（複数はカンマ区切り。空にすると無効）', getAddresses().join(', '));
    if (input === null) return;
    const list = input.split(',').map((s) => s.trim()).filter(Boolean);
    GM_setValue(STORAGE_KEY, list);
    alert(list.length ? '保存しました:\n' + list.join('\n') : 'BCCの自動追加を無効にしました');
  });

  const DONE_ATTR = 'data-auto-bcc-done';
  const log = (...a) => DEBUG && console.log('[AutoBCC]', ...a);
  const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
  const visible = (el) => !!el && el.offsetParent !== null;
  const label = (el) => (el.getAttribute('aria-label') || '').trim();

  // 本文エディタ（新規・返信・転送で共通）
  function findEditors() {
    return [...document.querySelectorAll('div[contenteditable="true"][role="textbox"]')].filter((el) => {
      if (!visible(el)) return false;
      const l = label(el);
      return /本文|message body|body/i.test(l) || el.closest('[id^="editorParent"]');
    });
  }

  const isBccField = (el) => /bcc/i.test(label(el)) && el.matches('[role="textbox"], [contenteditable="true"], input');

  function findBccInput(root) {
    return [...root.querySelectorAll('[role="textbox"], [contenteditable="true"], input')]
      .find((el) => visible(el) && isBccField(el)) || null;
  }

  // 宛先欄の右にある「Bcc」ボタン
  function findBccButton(root) {
    return [...root.querySelectorAll('button, [role="button"]')].find((el) => {
      if (!visible(el)) return false;
      const t = (el.textContent || '').trim();
      return t === 'Bcc' || t === 'BCC' || /bcc/i.test(label(el));
    }) || null;
  }

  // 本文から上にたどり、宛先欄を含む作成フォーム全体を探す
  function findComposeRoot(editor) {
    let el = editor;
    for (let i = 0; i < 40 && el; i++) {
      el = el.parentElement;
      if (!el) break;
      const hasTo = [...el.querySelectorAll('[role="textbox"], [contenteditable="true"]')]
        .some((x) => /^(宛先|to)$/i.test(label(x)));
      if (hasTo || findBccButton(el) || findBccInput(el)) return el;
    }
    return null;
  }

  function hasBcc(root, address) {
    const a = address.toLowerCase();
    const input = findBccInput(root);
    // Bcc欄の周辺（チップを含む行）にアドレスがあるか
    const area = input ? (input.closest('[role="group"], div') || input) : null;
    const scope = area ? area.parentElement || area : root;
    if ((scope.textContent || '').toLowerCase().includes(a)) return true;
    return [...scope.querySelectorAll('[title], [aria-label]')].some((el) =>
      ((el.getAttribute('title') || '') + ' ' + label(el)).toLowerCase().includes(a)
    );
  }

  function key(el, type, keyName, keyCode) {
    const ev = new KeyboardEvent(type, { key: keyName, code: keyName, bubbles: true, cancelable: true });
    Object.defineProperty(ev, 'keyCode', { get: () => keyCode });
    Object.defineProperty(ev, 'which', { get: () => keyCode });
    el.dispatchEvent(ev);
  }

  function typeAddress(input, address) {
    input.focus();
    if (input.tagName === 'INPUT') {
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set.call(input, address);
      input.dispatchEvent(new Event('input', { bubbles: true }));
    } else {
      // contenteditable は execCommand で入力するとReact側にも反映される
      document.execCommand('insertText', false, address);
    }
    // Enter で宛先チップとして確定させる
    key(input, 'keydown', 'Enter', 13);
    key(input, 'keypress', 'Enter', 13);
    key(input, 'keyup', 'Enter', 13);
  }

  async function process(editor) {
    const addresses = getAddresses();
    if (!addresses.length) return;

    const root = findComposeRoot(editor);
    if (!root || root.hasAttribute(DONE_ATTR)) return;
    root.setAttribute(DONE_ATTR, 'working');

    const prevFocus = document.activeElement;
    try {
      for (let attempt = 1; attempt <= 10; attempt++) {
        let input = findBccInput(root);

        if (!input) {
          const btn = findBccButton(root);
          if (btn) { log('Bccボタンをクリック'); btn.click(); await sleep(400); input = findBccInput(root); }
        }

        if (input) {
          const missing = addresses.filter((a) => !hasBcc(root, a));
          for (const a of missing) {
            typeAddress(findBccInput(root) || input, a);
            await sleep(600);
            log(hasBcc(root, a) ? 'BCCを追加: ' + a : 'BCCを入力しました（チップ化は画面で確認してください）: ' + a);
          }
          if (!missing.length) log('BCCは設定済み');
          root.setAttribute(DONE_ATTR, '1'); // 二重追加を防ぐため、入力したら完了扱い
          return;
        }
        await sleep(500);
      }
      log('Bcc欄が見つかりませんでした（OutlookのUI変更の可能性）');
      root.setAttribute(DONE_ATTR, 'failed');
    } finally {
      if (prevFocus && prevFocus !== document.body && document.contains(prevFocus)) prevFocus.focus();
    }
  }

  // 作成フォームや返信欄が開くのを監視
  let timer = null;
  const scan = () => {
    clearTimeout(timer);
    timer = setTimeout(() => findEditors().forEach(process), 500);
  };

  new MutationObserver(scan).observe(document.body, { childList: true, subtree: true });
  scan();
  log('起動しました。BCC:', getAddresses().join(', ') || '（未設定：メニューから設定してください）');
})();
