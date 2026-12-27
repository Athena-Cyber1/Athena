// @ts-check
/* ============================================================================
 * Athéna — Visionneuse Universelle Tous Formats (docs/file-viewer.js)
 * Gère 100 % des types de fichiers : PDF (Blob URL natif + texte extrait),
 * Images (Fit/100%), SVG (rendu + XML), Audio, Vidéo, CSV/TSV (tableau + brut),
 * Markdown (interprété + brut), DOCX/XLSX/ODT, HTML, JSON, Code hljs et Binaire Hex.
 * ============================================================================ */
(function () {
  'use strict';

  var activeBlobUrl = null;

  function revokeActiveBlob() {
    if (activeBlobUrl) {
      try { URL.revokeObjectURL(activeBlobUrl); } catch (_) {}
      activeBlobUrl = null;
    }
  }

  function dataUrlToBlobUrl(dataUrl, fallbackMime) {
    if (!dataUrl || typeof dataUrl !== 'string') return null;
    if (dataUrl.indexOf('blob:') === 0) return dataUrl;
    var comma = dataUrl.indexOf(',');
    if (comma < 0) return null;
    var header = dataUrl.slice(0, comma);
    var b64 = dataUrl.slice(comma + 1);
    var mimeMatch = header.match(/data:([^;]+)/i);
    var mime = (mimeMatch && mimeMatch[1]) || fallbackMime || 'application/octet-stream';
    try {
      var binStr = atob(b64);
      var len = binStr.length;
      var bytes = new Uint8Array(len);
      for (var i = 0; i < len; i++) bytes[i] = binStr.charCodeAt(i);
      var blob = new Blob([bytes], { type: mime });
      revokeActiveBlob();
      activeBlobUrl = URL.createObjectURL(blob);
      return activeBlobUrl;
    } catch (_) {
      return dataUrl;
    }
  }

  function formaterOctets(n) {
    if (!Number.isFinite(n) || n < 0) return '';
    if (n < 1024) return n + ' o';
    if (n < 1024 * 1024) return (n / 1024).toFixed(1) + ' Ko';
    return (n / (1024 * 1024)).toFixed(2) + ' Mo';
  }

  function parserCsvLignes(texte) {
    var lignes = String(texte || '').replace(/\r\n?/g, '\n').split('\n').filter(function (l) { return l.length > 0; });
    if (!lignes.length) return [];
    var first = lignes[0];
    var sep = (first.split('\t').length > 2) ? '\t' : ((first.split(';').length > first.split(',').length) ? ';' : ',');
    return lignes.slice(0, 500).map(function (line) {
      var cells = [];
      var cur = '';
      var inQ = false;
      for (var i = 0; i < line.length; i++) {
        var ch = line[i];
        if (ch === '"') {
          if (inQ && line[i + 1] === '"') { cur += '"'; i++; }
          else inQ = !inQ;
        } else if (ch === sep && !inQ) {
          cells.push(cur); cur = '';
        } else {
          cur += ch;
        }
      }
      cells.push(cur);
      return cells;
    });
  }

  function detecterCategorie(f, chemin) {
    if (f && f.categorie) return String(f.categorie).toLowerCase();
    var ext = (String(chemin || '').split('.').pop() || '').toLowerCase();
    if (/^(png|jpe?g|gif|webp|bmp|ico|avif)$/.test(ext)) return 'image';
    if (ext === 'svg') return 'svg';
    if (ext === 'pdf') return 'pdf';
    if (/^(mp3|wav|ogg|oga|flac|m4a|aac)$/.test(ext)) return 'audio';
    if (/^(mp4|webm|mov|mkv)$/.test(ext)) return 'video';
    if (/^(csv|tsv)$/.test(ext)) return 'csv';
    if (/^(md|markdown|mdx)$/.test(ext)) return 'markdown';
    if (/^(html?|xhtml)$/.test(ext)) return 'html';
    if (/^(docx|xlsx|odt)$/.test(ext)) return ext;
    if (f && f.hex_apercu) return 'binary';
    return 'code';
  }

  function renderUniversalFile(f, deps) {
    if (!f || !deps) return;
    var body = document.getElementById('rside-code-body');
    var crumb = document.getElementById('rside-code-crumb');
    var prevBtn = document.getElementById('rside-code-preview');
    var copyBtn = document.getElementById('rside-code-copy');
    var dlBtn = document.getElementById('rside-code-dl');
    var findBtn = document.getElementById('rside-code-find-btn');
    var findBar = document.getElementById('rside-code-findbar');
    var findIn = document.getElementById('rside-code-find-input');
    var findCnt = document.getElementById('rside-code-find-count');
    var findPrev = document.getElementById('rside-code-find-prev');
    var findNext = document.getElementById('rside-code-find-next');
    var findClose = document.getElementById('rside-code-find-close');

    var chemin = String(f.chemin || f.nom || 'fichier').replace(/\\/g, '/');
    if (crumb) { crumb.textContent = chemin.split('/').join('  ›  '); crumb.title = chemin; }

    var contenu = String(f.contenu != null ? f.contenu : '');
    var extBrut = (chemin.split('.').pop() || '').toLowerCase();
    var cat = detecterCategorie(f, chemin);
    var lang = String(f.langage || extBrut || 'text').toLowerCase();
    var estDiff = lang === 'diff' || /^diff\b/i.test(chemin);
    var estHtml = cat === 'html';
    var estMarkdown = cat === 'markdown';
    var estSvg = cat === 'svg';
    var estPdf = cat === 'pdf';
    var estCsv = cat === 'csv';
    var estMedia = cat === 'image' || cat === 'audio' || cat === 'video';
    var estBinary = cat === 'binary';

    if (lang === 'json' && contenu && contenu.length < 250000) {
      try { contenu = JSON.stringify(JSON.parse(contenu), null, 2); } catch (_) {}
    }

    var blobUrl = f.data_url ? dataUrlToBlobUrl(f.data_url, f.mime) : null;
    /* Les fichiers HTML, Markdown, SVG, PDF et CSV s'ouvrent directement en aperçu interprété */
    var modeApercu = estHtml || estMarkdown || estSvg || estPdf || estCsv;
    var matchRows = [];
    var matchIdx = -1;

    function resoudreCheminRelatif(baseChemin, rel) {
      var r = String(rel || '').trim().split('#')[0].split('?')[0];
      if (!r || /^(https?:|data:|blob:|mailto:|javascript:|\/\/)/i.test(r)) return null;
      var baseParts = String(baseChemin || '').replace(/\\/g, '/').split('/');
      baseParts.pop();
      var relParts = r.replace(/\\/g, '/').replace(/^\/+/, '').split('/');
      var stack = r.charAt(0) === '/' ? [] : baseParts.filter(Boolean);
      for (var i = 0; i < relParts.length; i++) {
        var seg = relParts[i];
        if (!seg || seg === '.') continue;
        if (seg === '..') { if (stack.length) stack.pop(); }
        else stack.push(seg);
      }
      return stack.join('/');
    }

    async function lireAssetLocal(cheminCible) {
      if (!cheminCible) return null;
      var norm = cheminCible.replace(/\\/g, '/').replace(/^\.\//, '');
      try {
        if (typeof deps.tousLesFichiersEspace === 'function') {
          var liste = deps.tousLesFichiersEspace() || [];
          for (var i = 0; i < liste.length; i++) {
            var it = liste[i];
            if (!it || it.contenu == null) continue;
            var p = String(it.chemin || it.nom || '').replace(/\\/g, '/').replace(/^\.\//, '');
            if (p === norm || p.endsWith('/' + norm)) return String(it.contenu);
          }
        }
      } catch (_) {}
      try {
        var sb = /** @type {any} */ (window).AthenaSandbox;
        if (sb && sb.vfs && typeof sb.vfs.read === 'function') {
          var vr = sb.vfs.read(norm);
          if (vr && vr.ok && typeof vr.contenu === 'string') return vr.contenu;
        }
      } catch (_) {}
      try {
        var cwd = typeof deps.dossierActif === 'function' ? String(deps.dossierActif() || '') : '';
        var url = '/api/read?chemin=' + encodeURIComponent(norm) + (cwd ? '&cwd=' + encodeURIComponent(cwd) : '');
        var resp = await fetch(url);
        if (resp && resp.ok) {
          var d = await resp.json();
          if (d && typeof d.contenu === 'string') return d.contenu;
        }
      } catch (_) {}
      return null;
    }

    async function assemblerHtmlComplet(htmlBrut, cheminHtml) {
      var out = String(htmlBrut || '');
      /* 1. Inlining des feuilles de style <link rel="stylesheet" href="..."> locales */
      var linkRe = /<link\b[^>]*rel\s*=\s*["']?stylesheet["']?[^>]*href\s*=\s*["']([^"']+)["'][^>]*>|<link\b[^>]*href\s*=\s*["']([^"']+)["'][^>]*rel\s*=\s*["']?stylesheet["']?[^>]*>/gi;
      var linkMatches = [];
      var lm;
      while ((lm = linkRe.exec(out)) !== null) {
        linkMatches.push({ full: lm[0], href: lm[1] || lm[2] });
      }
      for (var il = 0; il < linkMatches.length; il++) {
        var cCss = resoudreCheminRelatif(cheminHtml, linkMatches[il].href);
        if (!cCss) continue;
        var txtCss = await lireAssetLocal(cCss);
        if (txtCss != null) {
          out = out.replace(linkMatches[il].full, '<style data-inlined="' + cCss.replace(/"/g, '') + '">\n' + txtCss + '\n</style>');
        }
      }
      /* 2. Inlining des scripts <script ... src="..."></script> locaux */
      var scriptRe = /<script\b([^>]*?)\bsrc\s*=\s*["']([^"']+)["']([^>]*)>\s*<\/script>/gi;
      var scriptMatches = [];
      var sm;
      while ((sm = scriptRe.exec(out)) !== null) {
        scriptMatches.push({ full: sm[0], before: sm[1] || '', src: sm[2], after: sm[3] || '' });
      }
      for (var is = 0; is < scriptMatches.length; is++) {
        var cJs = resoudreCheminRelatif(cheminHtml, scriptMatches[is].src);
        if (!cJs) continue;
        var txtJs = await lireAssetLocal(cJs);
        if (txtJs != null) {
          var isMod = /\btype\s*=\s*["']?module["']?/i.test(scriptMatches[is].before + ' ' + scriptMatches[is].after);
          var safeJs = txtJs.replace(/<\/script>/gi, '<\\/script>');
          out = out.replace(scriptMatches[is].full, '<script' + (isMod ? ' type="module"' : '') + ' data-inlined="' + cJs.replace(/"/g, '') + '">\n' + safeJs + '\n</script>');
        }
      }
      return out;
    }

    var renderToken = 0;

    function rendreCodeLignes(texteSource, langForce) {
      renderToken += 1;
      var myToken = renderToken;
      var pre = document.createElement('pre');
      pre.className = 'rside-code-pre';
      var codeEl = document.createElement('code');
      var lignesBrutes = String(texteSource || '').replace(/\r\n?/g, '\n').split('\n');
      var lg = langForce || lang;
      var grandFichier = lignesBrutes.length > 450;
      var colore = (!estDiff && !grandFichier && typeof deps.colorerCodeBloc === 'function')
        ? deps.colorerCodeBloc(lg, texteSource) : null;
      var lignesHtml = colore && typeof deps.decouperHtmlHljsParLigne === 'function'
        ? deps.decouperHtmlHljsParLigne(colore) : null;
      codeEl.className = colore ? ('hljs language-' + lg) : 'hljs';

      /* Délégation d'événements unique sur <pre> (1 listener au lieu de N closures) */
      pre.addEventListener('click', function (ev) {
        var target = /** @type {HTMLElement|null} */ (ev.target);
        var lnEl = target && target.closest ? target.closest('.rside-code-ln') : null;
        if (!lnEl) return;
        var rowEl = lnEl.closest('.rside-code-row');
        if (!rowEl || !body) return;
        var prev = body.querySelector('.rside-code-row.is-selected');
        if (prev && prev !== rowEl) prev.classList.remove('is-selected');
        rowEl.classList.toggle('is-selected');
      });

      function construireRange(debutIdx, finIdx, htmlArr) {
        var frag = document.createDocumentFragment();
        for (var idx = debutIdx; idx < finIdx; idx++) {
          var raw = lignesBrutes[idx];
          var row = document.createElement('span');
          row.className = 'rside-code-row';
          row.dataset.line = String(idx + 1);
          if (estDiff) {
            if (/^\+(?!\+\+)/.test(raw)) row.classList.add('diff-add');
            else if (/^-(?!--)/.test(raw)) row.classList.add('diff-del');
            else if (/^@@/.test(raw) || /^diff --git/.test(raw)) row.classList.add('diff-hunk');
          }
          var ln = document.createElement('span');
          ln.className = 'rside-code-ln';
          ln.textContent = String(idx + 1);
          var txt = document.createElement('span');
          txt.className = 'rside-code-txt';
          if (htmlArr && htmlArr[idx] != null) txt.innerHTML = htmlArr[idx] || ' ';
          else txt.textContent = raw || ' ';
          row.append(ln, txt);
          frag.appendChild(row);
        }
        return frag;
      }

      var premierLot = grandFichier ? Math.min(350, lignesBrutes.length) : lignesBrutes.length;
      codeEl.appendChild(construireRange(0, premierLot, lignesHtml));
      pre.appendChild(codeEl);
      if (body) body.appendChild(pre);

      /* Rendu incrémental sans bloquer le thread principal pour les gros fichiers */
      if (grandFichier && premierLot < lignesBrutes.length) {
        var scheduleIdle = typeof requestIdleCallback === 'function'
          ? requestIdleCallback
          : function (cb) { return setTimeout(cb, 16); };
        var cursor = premierLot;
        var step = 400;
        var ajouterSuite = function () {
          if (myToken !== renderToken || !pre.isConnected) return;
          var next = Math.min(cursor + step, lignesBrutes.length);
          codeEl.appendChild(construireRange(cursor, next, null));
          cursor = next;
          if (cursor < lignesBrutes.length) {
            scheduleIdle(ajouterSuite);
          } else if (!estDiff && typeof deps.colorerCodeBloc === 'function'
              && typeof deps.decouperHtmlHljsParLigne === 'function' && texteSource.length < 180000) {
            scheduleIdle(function () {
              if (myToken !== renderToken || !pre.isConnected) return;
              var colDif = deps.colorerCodeBloc(lg, texteSource);
              var htmlDif = colDif ? deps.decouperHtmlHljsParLigne(colDif) : null;
              if (!htmlDif) return;
              codeEl.className = 'hljs language-' + lg;
              var txts = codeEl.querySelectorAll('.rside-code-txt');
              for (var k = 0; k < txts.length && k < htmlDif.length; k++) {
                txts[k].innerHTML = htmlDif[k] || ' ';
              }
            });
          }
        };
        scheduleIdle(ajouterSuite);
      }
    }

    function rendreVue() {
      if (!body) return;
      body.replaceChildren();
      body.classList.toggle('is-md-preview', estMarkdown && modeApercu);

      if (cat === 'image' && blobUrl) {
        var wrap = document.createElement('div');
        wrap.className = 'rside-media-wrap';
        var img = document.createElement('img');
        img.className = 'rside-media-img';
        img.src = blobUrl;
        img.alt = f.nom || chemin;
        var meta = document.createElement('div');
        meta.className = 'rside-media-meta';
        meta.textContent = (f.mime || 'image') + (f.octets ? (' · ' + formaterOctets(f.octets)) : '');
        img.onload = function () {
          meta.textContent = img.naturalWidth + ' × ' + img.naturalHeight + ' px · ' + (f.mime || 'image') + (f.octets ? (' · ' + formaterOctets(f.octets)) : '');
        };
        img.addEventListener('click', function () { img.classList.toggle('zoom-100'); });
        wrap.append(img, meta);
        body.appendChild(wrap);
        return;
      }

      if (cat === 'audio' && blobUrl) {
        var wrapA = document.createElement('div');
        wrapA.className = 'rside-media-wrap';
        var aud = document.createElement('audio');
        aud.className = 'rside-audio-player';
        aud.controls = true;
        aud.src = blobUrl;
        var metaA = document.createElement('div');
        metaA.className = 'rside-media-meta';
        metaA.textContent = (f.nom || chemin) + ' · ' + (f.mime || 'audio') + (f.octets ? (' · ' + formaterOctets(f.octets)) : '');
        wrapA.append(aud, metaA);
        body.appendChild(wrapA);
        return;
      }

      if (cat === 'video' && blobUrl) {
        var wrapV = document.createElement('div');
        wrapV.className = 'rside-media-wrap';
        var vid = document.createElement('video');
        vid.className = 'rside-video-player';
        vid.controls = true;
        vid.src = blobUrl;
        var metaV = document.createElement('div');
        metaV.className = 'rside-media-meta';
        metaV.textContent = (f.nom || chemin) + ' · ' + (f.mime || 'video') + (f.octets ? (' · ' + formaterOctets(f.octets)) : '');
        wrapV.append(vid, metaV);
        body.appendChild(wrapV);
        return;
      }

      if (estSvg && modeApercu && blobUrl) {
        var wrapS = document.createElement('div');
        wrapS.className = 'rside-media-wrap';
        var imgS = document.createElement('img');
        imgS.className = 'rside-media-img';
        imgS.src = blobUrl;
        imgS.alt = f.nom || chemin;
        imgS.addEventListener('click', function () { imgS.classList.toggle('zoom-100'); });
        var metaS = document.createElement('div');
        metaS.className = 'rside-media-meta';
        metaS.textContent = 'SVG vectoriel' + (f.octets ? (' · ' + formaterOctets(f.octets)) : '');
        wrapS.append(imgS, metaS);
        body.appendChild(wrapS);
        return;
      }

      if (estPdf) {
        if (modeApercu && blobUrl) {
          /* Utilise un vrai Blob URL dans <embed> + repli <iframe> :
             fonctionne nativement dans Chromium / WebView2 sans être bloqué
             par la restriction Chrome contre data:application/pdf. */
          var emb = document.createElement('embed');
          emb.className = 'rside-pdf-frame';
          emb.type = 'application/pdf';
          emb.src = blobUrl + '#view=FitH';
          body.appendChild(emb);
          return;
        }
        rendreCodeLignes(contenu || '(Aucun texte extractible dans ce PDF — basculez en aperçu visuel.)', 'plaintext');
        return;
      }

      if (estCsv && modeApercu) {
        var rows = parserCsvLignes(contenu);
        if (rows.length) {
          var wrapC = document.createElement('div');
          wrapC.className = 'rside-csv-wrap';
          var tbl = document.createElement('table');
          tbl.className = 'rside-csv-table';
          var thead = document.createElement('thead');
          var trH = document.createElement('tr');
          rows[0].forEach(function (c) { var th = document.createElement('th'); th.textContent = c; trH.appendChild(th); });
          thead.appendChild(trH);
          tbl.appendChild(thead);
          var tbody = document.createElement('tbody');
          rows.slice(1).forEach(function (r) {
            var tr = document.createElement('tr');
            r.forEach(function (c) { var td = document.createElement('td'); td.textContent = c; td.title = c; tr.appendChild(td); });
            tbody.appendChild(tr);
          });
          tbl.appendChild(tbody);
          wrapC.appendChild(tbl);
          body.appendChild(wrapC);
          return;
        }
      }

      if (estHtml && modeApercu) {
        renderToken += 1;
        var htmlTok = renderToken;
        var htmlFrame = document.createElement('iframe');
        htmlFrame.className = 'rside-pdf-frame';
        htmlFrame.setAttribute('sandbox', 'allow-scripts allow-same-origin allow-forms allow-modals');
        htmlFrame.setAttribute('title', f.nom || 'Aperçu HTML');
        body.appendChild(htmlFrame);
        assemblerHtmlComplet(contenu, chemin).then(function (htmlFinal) {
          if (htmlTok !== renderToken || !htmlFrame.isConnected) return;
          htmlFrame.srcdoc = htmlFinal;
        }).catch(function () {
          if (htmlTok !== renderToken || !htmlFrame.isConnected) return;
          htmlFrame.srcdoc = contenu;
        });
        return;
      }

      if (estMarkdown && modeApercu && typeof deps.formater === 'function') {
        var mdWrap = document.createElement('div');
        mdWrap.className = 'rside-md-preview md';
        mdWrap.appendChild(deps.formater(contenu));
        body.appendChild(mdWrap);
        return;
      }

      if (estBinary) {
        var barB = document.createElement('div');
        barB.className = 'rside-binary-bar';
        barB.textContent = 'Fichier binaire · ' + (f.mime || 'application/octet-stream') + (f.octets ? (' · ' + formaterOctets(f.octets)) : '');
        var hexPre = document.createElement('pre');
        hexPre.className = 'rside-hex-view';
        hexPre.textContent = f.hex_apercu || '(Aperçu hexadécimal indisponible)';
        body.append(barB, hexPre);
        return;
      }

      rendreCodeLignes(contenu, (cat === 'docx' || cat === 'xlsx' || cat === 'odt') ? 'plaintext' : lang);
    }

    function executerRecherche(q) {
      if (!body) return;
      body.querySelectorAll('.rside-code-row.is-match, .rside-code-row.is-current-match').forEach(function (r) {
        r.classList.remove('is-match', 'is-current-match');
      });
      matchRows = [];
      matchIdx = -1;
      var needle = String(q || '').trim().toLowerCase();
      if (!needle) { if (findCnt) findCnt.textContent = '0/0'; return; }
      body.querySelectorAll('.rside-code-row').forEach(function (r) {
        var t = (r.querySelector('.rside-code-txt') || r).textContent || '';
        if (t.toLowerCase().indexOf(needle) >= 0) { r.classList.add('is-match'); matchRows.push(r); }
      });
      if (matchRows.length) {
        matchIdx = 0;
        matchRows[0].classList.add('is-current-match');
        matchRows[0].scrollIntoView({ block: 'center', behavior: 'smooth' });
      }
      if (findCnt) findCnt.textContent = matchRows.length ? ((matchIdx + 1) + '/' + matchRows.length) : '0/0';
    }

    function allerOccurrence(delta) {
      if (!matchRows.length) return;
      matchRows[matchIdx].classList.remove('is-current-match');
      matchIdx = (matchIdx + delta + matchRows.length) % matchRows.length;
      matchRows[matchIdx].classList.add('is-current-match');
      matchRows[matchIdx].scrollIntoView({ block: 'center', behavior: 'smooth' });
      if (findCnt) findCnt.textContent = (matchIdx + 1) + '/' + matchRows.length;
    }

    if (prevBtn) {
      var peutBasculer = estMarkdown || estHtml || estSvg || (estPdf && Boolean(contenu)) || estCsv;
      prevBtn.hidden = !peutBasculer;
      var majPrevBtn = function () {
        if (peutBasculer) {
          prevBtn.title = modeApercu ? 'Voir le texte / code brut' : 'Voir l’aperçu rendu';
          prevBtn.setAttribute('aria-label', prevBtn.title);
          if (typeof deps.icoSvg === 'function') prevBtn.replaceChildren(deps.icoSvg(modeApercu ? 'code' : 'eye'));
        } else {
          prevBtn.hidden = true;
        }
      };
      majPrevBtn();
      prevBtn.onclick = function () {
        if (!peutBasculer) return;
        modeApercu = !modeApercu;
        if (findBar && modeApercu) findBar.hidden = true;
        majPrevBtn();
        rendreVue();
      };
    }

    var commentBtn = document.getElementById('rside-code-comment');
    if (commentBtn) {
      commentBtn.onclick = function () {
        var cApi = /** @type {any} */ (window).AthenaComments;
        if (!cApi || typeof cApi.openCommentModal !== 'function') return;
        var selRow = body ? body.querySelector('.rside-code-row.is-selected') : null;
        var lineNum = selRow && selRow.getAttribute('data-line');
        var selTxt = '';
        try { selTxt = String((window.getSelection && window.getSelection().toString()) || '').trim(); } catch (_) {}
        if (!selTxt && selRow) {
          var txtSpan = selRow.querySelector('.rside-code-txt');
          selTxt = txtSpan ? String(txtSpan.textContent || '').trim() : '';
        }
        var targetLbl = chemin + (lineNum ? (':' + lineNum) : (estHtml && modeApercu ? ' (aperçu HTML)' : ''));
        cApi.openCommentModal({
          anchor: commentBtn,
          source: (estHtml && modeApercu) ? 'preview' : 'code',
          target: targetLbl,
          excerpt: selTxt,
        });
      };
    }

    if (copyBtn) {
      copyBtn.hidden = estMedia && !contenu;
      copyBtn.onclick = function () {
        if (typeof deps.copierTexte === 'function') deps.copierTexte(contenu || f.hex_apercu || '', copyBtn);
      };
    }

    if (dlBtn) {
      dlBtn.onclick = function () {
        var a = document.createElement('a');
        if (blobUrl) {
          a.href = blobUrl;
          a.download = f.nom || chemin.split('/').pop() || 'fichier';
          a.click();
          return;
        }
        var blob = new Blob([contenu], { type: 'text/plain;charset=utf-8' });
        var u = URL.createObjectURL(blob);
        a.href = u;
        a.download = f.nom || chemin.split('/').pop() || 'fichier';
        a.click();
        setTimeout(function () { URL.revokeObjectURL(u); }, 1500);
      };
    }

    if (findBtn && findBar && findIn) {
      findBtn.hidden = estMedia || estBinary || (estPdf && modeApercu);
      findBtn.onclick = function () {
        if (modeApercu && (estMarkdown || estSvg || estCsv)) {
          modeApercu = false;
          rendreVue();
        }
        findBar.hidden = !findBar.hidden;
        if (!findBar.hidden) { findIn.focus(); /** @type {HTMLInputElement} */ (findIn).select(); executerRecherche(/** @type {HTMLInputElement} */ (findIn).value); }
        else executerRecherche('');
      };
      findIn.oninput = function () { executerRecherche(/** @type {HTMLInputElement} */ (findIn).value); };
      findIn.onkeydown = function (ev) {
        if (ev.key === 'Enter') { ev.preventDefault(); allerOccurrence(ev.shiftKey ? -1 : 1); }
        else if (ev.key === 'Escape') { findBar.hidden = true; executerRecherche(''); }
      };
      if (findPrev) findPrev.onclick = function () { allerOccurrence(-1); };
      if (findNext) findNext.onclick = function () { allerOccurrence(1); };
      if (findClose) findClose.onclick = function () { findBar.hidden = true; executerRecherche(''); };
    }

    if (findBar) findBar.hidden = true;
    rendreVue();
  }

  if (typeof window !== 'undefined') {
    /** @type {any} */ (window).AthenaFileViewer = {
      renderUniversalFile: renderUniversalFile,
      dataUrlToBlobUrl: dataUrlToBlobUrl,
      revokeActiveBlob: revokeActiveBlob,
    };
  }
})();
