// ==UserScript==
// @name         Gmail 自動BCC
// @namespace    https://mail.google.com/
// @version      1.1
// @description  Gmailで新規作成・返信・転送を開いたとき、BCCに指定アドレスを自動で追加する
// @match        https://mail.google.com/*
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

  // 本文エディタ（新規・返信・転送で共通）
  const EDITOR_SEL = 'div[g_editable="true"][role="textbox"]';

  // 本文から上にたどり、宛先欄を含む作成ウィンドウ全体を探す
  function findComposeRoot(editor) {
    let el = editor;
    for (let i = 0; i < 30 && el; i++) {
      el = el.parentElement;
      if (!el) break;
      if (el.querySelector('input[name="subjectbox"]') ||
          el.querySelector('[aria-label*="Bcc" i]') ||
          el.querySelector('input[name="to"], textarea[name="to"]')) {
        return el;
      }
    }
    return null;
  }

  function hasBcc(root, address) {
    const a = address.toLowerCase();
    // 確定済みの宛先チップ
    for (const el of root.querySelectorAll('[email], [data-hovercard-id]')) {
      const v = (el.getAttribute('email') || el.getAttribute('data-hovercard-id') || '').toLowerCase();
      if (v === a) return true;
    }
    // 古いUIの非表示フィールド
    for (const el of root.querySelectorAll('input[name="bcc"], textarea[name="bcc"]')) {
      if ((el.value || '').toLowerCase().includes(a)) return true;
    }
    return false;
  }

  function findBccInput(root) {
    const list = root.querySelectorAll(
      'input[aria-label*="Bcc" i], textarea[aria-label*="Bcc" i], textarea[name="bcc"]'
    );
    return [...list].find(visible) || null;
  }

  // 「Bcc」リンク（日本語UI・英語UIの両方に対応）
  function findBccToggle(root) {
    const cands = root.querySelectorAll('span[role="link"], [data-tooltip*="Bcc" i], [aria-label*="Bcc" i]');
    return [...cands].find((el) => {
      if (!visible(el) || el.matches('input, textarea')) return false;
      const t = (el.getAttribute('aria-label') || '') + ' ' + (el.textContent || '');
      return /bcc/i.test(t);
    }) || null;
  }

  function keyEvent(type, key, keyCode, opts = {}) {
    const ev = new KeyboardEvent(type, { key, bubbles: true, cancelable: true, ...opts });
    Object.defineProperty(ev, 'keyCode', { get: () => keyCode });
    Object.defineProperty(ev, 'which', { get: () => keyCode });
    return ev;
  }

  // 返信の宛先欄が畳まれているときは Ctrl+Shift+B（Bcc表示のショートカット）で開く
  function openBccByShortcut(editor) {
    editor.dispatchEvent(keyEvent('keydown', 'B', 66, { ctrlKey: true, shiftKey: true }));
  }

  function typeAddress(input, address) {
    input.focus();
    const proto = input.tagName === 'TEXTAREA' ? HTMLTextAreaElement.prototype : HTMLInputElement.prototype;
    Object.getOwnPropertyDescriptor(proto, 'value').set.call(input, address);
    input.dispatchEvent(new Event('input', { bubbles: true }));
    // Enter → blur で宛先チップとして確定させる
    input.dispatchEvent(keyEvent('keydown', 'Enter', 13));
    input.dispatchEvent(keyEvent('keyup', 'Enter', 13));
    input.blur();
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
        const missing = addresses.filter((a) => !hasBcc(root, a));
        if (!missing.length) { log('BCCは設定済み'); root.setAttribute(DONE_ATTR, '1'); return; }

        let input = findBccInput(root);
        if (!input) {
          const toggle = findBccToggle(root);
          if (toggle) { log('Bccリンクをクリック'); toggle.click(); }
          else { log('Bccリンクがないのでショートカットで開く'); openBccByShortcut(editor); }
          await sleep(300);
          input = findBccInput(root);
        }

        if (input) {
          for (const a of missing) {
            typeAddress(findBccInput(root) || input, a);
            await sleep(300);
            if (hasBcc(root, a)) log('BCCを追加:', a);
          }
        }
        await sleep(400);
      }
      log('BCCを追加できませんでした（GmailのUI変更の可能性）');
      root.setAttribute(DONE_ATTR, 'failed');
    } finally {
      // 入力中だった場所へフォーカスを戻す
      if (prevFocus && prevFocus !== document.body && document.contains(prevFocus)) prevFocus.focus();
    }
  }

  // 作成ウィンドウや返信欄が開くのを監視
  let timer = null;
  const scan = () => {
    clearTimeout(timer);
    timer = setTimeout(() => {
      document.querySelectorAll(EDITOR_SEL).forEach((ed) => {
        if (visible(ed)) process(ed);
      });
    }, 400);
  };

  new MutationObserver(scan).observe(document.body, { childList: true, subtree: true });
  scan();
  log('起動しました。BCC:', getAddresses().join(', ') || '（未設定：メニューから設定してください）');
})();
