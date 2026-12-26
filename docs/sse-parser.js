// @ts-check
/**
 * Athéna — Parseur SSE unifié multi-fournisseurs (docs/sse-parser.js).
 * - Gère OpenAI / NVIDIA / OpenRouter (choices[0].delta), Anthropic (content_block_delta)
 *   et les balises <think>…</think> embarquées dans le flux texte.
 * - Accumule les tool_calls fragmentés et fournit le convertisseur vers blocs Athéna.
 */
(function () {
  'use strict';

  /**
   * @typedef {Object} ParsedSseEvent
   * @property {boolean} [done]
   * @property {{ message: string, status: number }} [error]
   * @property {string} [content]
   * @property {string} [reasoning]
   * @property {Array<any>} [toolCallsDelta]
   * @property {string} [finishReason]
   * @property {string} [model]
   * @property {any} [usage]
   */

  /**
   * Parse une ligne SSE `data: ...` en événement normalisé.
   * @param {string} rawLine
   * @returns {ParsedSseEvent | null}
   */
  function parseSseLine(rawLine) {
    let ligne = String(rawLine || '');
    if (ligne.charAt(0) === '\r') ligne = ligne.slice(1);
    if (ligne.indexOf('data:') !== 0) return null;
    const donnees = ligne.slice(5).replace(/^ /, '');
    if (!donnees) return null;
    if (donnees === '[DONE]') return { done: true };

    /** @type {any} */
    let d = null;
    try { d = JSON.parse(donnees); } catch { return null; }
    if (!d || typeof d !== 'object') return null;

    if (d.error) {
      return {
        error: {
          message: String((d.error && d.error.message) || 'erreur de flux'),
          status: Number((d.error && d.error.status) || 500),
        },
      };
    }

    /** @type {ParsedSseEvent} */
    const ev = {};
    if (d.model) ev.model = String(d.model);
    if (d.usage) ev.usage = d.usage;

    // 1. Format Anthropic natif (Messages SSE)
    if (typeof d.type === 'string') {
      if (d.type === 'content_block_delta' && d.delta) {
        if (d.delta.type === 'text_delta' && typeof d.delta.text === 'string') {
          ev.content = d.delta.text;
        } else if (d.delta.type === 'thinking_delta' && typeof d.delta.thinking === 'string') {
          ev.reasoning = d.delta.thinking;
        }
        return ev;
      }
      if (d.type === 'message_delta') {
        if (d.delta && d.delta.stop_reason) ev.finishReason = String(d.delta.stop_reason);
        if (d.usage) ev.usage = d.usage;
        return ev;
      }
      if (d.type === 'message_stop') {
        ev.done = true;
        return ev;
      }
    }

    // 2. Format OpenAI / NVIDIA / OpenRouter / Gemini-compat
    const ch = d.choices && d.choices[0];
    const delta = (ch && ch.delta) || {};
    if (ch && ch.finish_reason) ev.finishReason = String(ch.finish_reason);

    if (typeof delta.reasoning_content === 'string' && delta.reasoning_content) {
      ev.reasoning = delta.reasoning_content;
    } else if (typeof delta.reasoning === 'string' && delta.reasoning) {
      ev.reasoning = delta.reasoning;
    } else if (Array.isArray(delta.reasoning_details)) {
      let buf = '';
      for (let i = 0; i < delta.reasoning_details.length; i++) {
        const rd = delta.reasoning_details[i] || {};
        if (typeof rd.text === 'string' && rd.text) buf += rd.text;
        else if (typeof rd.summary === 'string' && rd.summary) buf += rd.summary;
      }
      if (buf) ev.reasoning = buf;
    }

    if (typeof delta.content === 'string' && delta.content.length > 0) {
      ev.content = delta.content;
    }
    if (Array.isArray(delta.tool_calls) && delta.tool_calls.length > 0) {
      ev.toolCallsDelta = delta.tool_calls;
    }

    return ev;
  }

  /**
   * Séparateur en continu des balises `<think>...</think>` embarquées dans `delta.content`.
   * Empêche les modèles qui émettent `<think>` en texte brut de fuiter leur CoT dans la réponse.
   */
  function createThinkSplitter() {
    let inThink = false;
    let carry = '';
    const OPEN = '<think>';
    const CLOSE = '</think>';

    /**
     * @param {string} chunk
     * @returns {{ content: string, reasoning: string }}
     */
    function push(chunk) {
      let s = carry + String(chunk || '');
      carry = '';
      let outContent = '';
      let outReasoning = '';

      while (s.length > 0) {
        if (!inThink) {
          const idx = s.indexOf(OPEN);
          if (idx >= 0) {
            outContent += s.slice(0, idx);
            s = s.slice(idx + OPEN.length);
            inThink = true;
            continue;
          }
          // Garder un suffixe potentiel de `<think>` incomplet en fin de chunk
          let hold = 0;
          for (let k = Math.min(OPEN.length - 1, s.length); k >= 1; k--) {
            if (OPEN.startsWith(s.slice(-k))) { hold = k; break; }
          }
          outContent += hold ? s.slice(0, -hold) : s;
          carry = hold ? s.slice(-hold) : '';
          break;
        } else {
          const idx = s.indexOf(CLOSE);
          if (idx >= 0) {
            outReasoning += s.slice(0, idx);
            s = s.slice(idx + CLOSE.length);
            inThink = false;
            continue;
          }
          let hold = 0;
          for (let k = Math.min(CLOSE.length - 1, s.length); k >= 1; k--) {
            if (CLOSE.startsWith(s.slice(-k))) { hold = k; break; }
          }
          outReasoning += hold ? s.slice(0, -hold) : s;
          carry = hold ? s.slice(-hold) : '';
          break;
        }
      }
      return { content: outContent, reasoning: outReasoning };
    }

    /** @returns {{ content: string, reasoning: string }} */
    function flush() {
      const rem = carry;
      carry = '';
      return inThink ? { content: '', reasoning: rem } : { content: rem, reasoning: '' };
    }

    return { push, flush, isInThink: () => inThink };
  }

  /**
   * Accumule les deltas `tool_calls` fragmentés par index.
   * @param {Array<{ id: string, name: string, args: string }>} appels
   * @param {Array<any>} toolCallsDelta
   */
  function accumulerToolCalls(appels, toolCallsDelta) {
    if (!Array.isArray(toolCallsDelta)) return appels;
    for (let i = 0; i < toolCallsDelta.length; i++) {
      const tc = toolCallsDelta[i];
      if (!tc) continue;
      const idx = (typeof tc.index === 'number' && tc.index >= 0) ? tc.index : i;
      if (!appels[idx]) appels[idx] = { id: '', name: '', args: '' };
      if (typeof tc.id === 'string' && tc.id) appels[idx].id = tc.id;
      if (tc.function) {
        if (typeof tc.function.name === 'string') appels[idx].name += tc.function.name;
        if (typeof tc.function.arguments === 'string') appels[idx].args += tc.function.arguments;
      }
    }
    return appels;
  }

  const api = {
    parseSseLine,
    createThinkSplitter,
    accumulerToolCalls,
  };

  if (typeof window !== 'undefined') /** @type {any} */ (window).AthenaSseParser = api;
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
})();
