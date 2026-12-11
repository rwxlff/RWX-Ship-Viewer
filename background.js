// background.js - Script de background para bypass CORS

chrome.runtime.onMessage.addListener((request, sender, sendResponse) => {
  if (request.action === 'fetchLoanerMatrix') {
    fetch('https://support.robertsspaceindustries.com/hc/en-us/articles/360003093114-Loaner-Ship-Matrix')
      .then(response => response.text())
      .then(html => {
        sendResponse({ success: true, html: html });
      })
      .catch(error => {
        sendResponse({ success: false, error: error.message });
      });
    return true; // Mantém o canal aberto para resposta assíncrona
  }

  // Monta a galeria de vídeos do canal oficial da CIG (@RobertsSpaceInd) para o nome da nave.
  // Feito aqui (background) para driblar o CORS do youtube.com.
  if (request.action === 'fetchYtVideos') {
    const CIG = 'UCTeLqJq1mXUX5WWoNXLmOIA'; // channelId oficial do @RobertsSpaceInd
    const query = request.query || '';
    const words = query.toLowerCase().split(/\s+/).filter(w => w.length >= 2);
    const COMMON = new Set(['mk', 'ii', 'iii', 'the', 'and', 'for', 'of']);
    // filtro de variantes da mesma linha (ex.: Sabre vs Sabre Raven vs Sabre Raven EX):
    // reqTok = tokens curtos próprios que o vídeo DEVE conter; exclTok = tokens de OUTRAS variantes proibidos no TÍTULO.
    const reqTok = Array.isArray(request.requireTokens) ? request.requireTokens : [];
    const exclTok = Array.isArray(request.excludeTokens) ? request.excludeTokens : [];
    const hasWord = (text, w) => new RegExp('\\b' + w.replace(/[.*+?^${}()|[\]\\]/g, '\\$&') + '\\b').test((text || '').toLowerCase());
    const variantOk = (matchText, title) => reqTok.every(w => hasWord(matchText, w)) && !exclTok.some(w => hasWord(title, w));
    // pontua o quanto um TEXTO (título ou descrição) bate com o nome da nave. O código do modelo
    // (palavra com dígito, ex.: F7A/C8R/890) pesa MUITO mais que palavras comuns (Hornet/Mk/II) e casa
    // também pelo radical (F7A -> "F7"), p/ não confundir "F7A Hornet Mk II" com "Super Hornet Mk II".
    const scoreText = (tl) => {
      const tw = tl.split(/[^a-z0-9]+/).filter(Boolean);
      const comp = tl.replace(/[^a-z0-9]/g, ''); // sem pontuação: casa acrônimos "M.O.L.E." -> "mole"
      const fuzzy = (w) => {
        if (tl.indexOf(w) !== -1 || comp.indexOf(w) !== -1) return true; // substring / acrônimo
        const need = Math.max(4, Math.ceil(w.length * 0.7));
        return tw.some(t => { let k = 0; const n = Math.min(t.length, w.length); while (k < n && t[k] === w[k]) k++; return k >= need; }); // prefixo (trocadilho)
      };
      let s = 0;
      for (const w of words) {
        if (/\d/.test(w)) { const stem = w.replace(/[a-z]+$/, ''); if (tl.indexOf(w) !== -1 || comp.indexOf(w) !== -1 || (stem.length >= 2 && stem !== w && comp.indexOf(stem) !== -1)) s += 10; }
        else if (w.length <= 2 || COMMON.has(w)) { if (tl.indexOf(w) !== -1) s += 1; }
        else { if (fuzzy(w)) s += 3; }
      }
      return s;
    };
    // palavras "significativas" do nome: código do modelo (tem dígito) ou palavra real (>2 letras, não comum).
    // Mk/II/the... são opcionais. Um texto só "contém o nome" se TODAS as significativas casarem.
    const sigWords = words.filter(w => /\d/.test(w) || (w.length > 2 && !COMMON.has(w)));
    const wordHit = (tl, comp, tw, w) => {
      if (/\d/.test(w)) { const stem = w.replace(/[a-z]+$/, ''); return (tl.indexOf(w) !== -1 || comp.indexOf(w) !== -1 || (stem.length >= 2 && stem !== w && comp.indexOf(stem) !== -1)); }
      const esc = w.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
      if (new RegExp('\\b' + esc + '\\b').test(tl)) return true; // palavra INTEIRA (evita "taurus" casar dentro de "centaurus")
      const need = Math.max(4, Math.ceil(w.length * 0.7));
      return tw.some(t => { let k = 0; const n = Math.min(t.length, w.length); while (k < n && t[k] === w[k]) k++; return k >= need; }); // prefixo
    };
    // true se o TEXTO contém o nome completo da nave (todas as palavras significativas presentes)
    const nameInText = (text) => {
      const tl = (text || '').toLowerCase(); const tw = tl.split(/[^a-z0-9]+/).filter(Boolean); const comp = tl.replace(/[^a-z0-9]/g, '');
      if (!sigWords.length) return tl.indexOf(query.toLowerCase()) !== -1;
      return sigWords.every(w => wordHit(tl, comp, tw, w));
    };
    // "família": palavras reais do nome sem o código de variante (ex.: "C2 Hercules" -> ["hercules"]).
    // Usado só como último recurso: quando a variante exata (C2) não tem vídeo próprio, mostramos os da família.
    const realWords = sigWords.filter(w => !/\d/.test(w));
    const hasCode = sigWords.some(w => /\d/.test(w));
    const familyInText = (text) => {
      if (!realWords.length) return false;
      const tl = (text || '').toLowerCase(); const tw = tl.split(/[^a-z0-9]+/).filter(Boolean); const comp = tl.replace(/[^a-z0-9]/g, '');
      return realWords.every(w => wordHit(tl, comp, tw, w));
    };
    // extrai todos os vídeos DO CANAL numa busca, com pontuação e flags de "nome no título/descrição"
    const extract = (html) => {
      const parts = html.split('"videoRenderer":{"videoId":"');
      const list = []; const seen = new Set();
      for (let i = 1; i < parts.length; i++) {
        const seg = parts[i]; const id = seg.slice(0, 11);
        if (!/^[\w-]{11}$/.test(id) || seen.has(id)) continue;
        if (seg.indexOf('"browseId":"' + CIG + '"') === -1) continue; // só vídeos do canal da CIG
        let t = null;
        const tm = seg.match(/"title":\{"runs":\[\{"text":"((?:[^"\\]|\\.)*)"/);
        if (tm) { try { t = JSON.parse('"' + tm[1] + '"'); } catch (e) { t = tm[1]; } }
        let desc = '';
        const di = seg.indexOf('"descriptionSnippet"');
        if (di >= 0) { const ch = seg.slice(di, di + 1200); const rm = [...ch.matchAll(/"text":"((?:[^"\\]|\\.)*)"/g)]; desc = rm.map(m => { try { return JSON.parse('"' + m[1] + '"'); } catch (e) { return m[1]; } }).join(''); }
        seen.add(id);
        list.push({ id, title: t, blob: ((t || '') + ' ' + desc), ts: scoreText((t || '').toLowerCase()), titleHit: nameInText(t), descHit: nameInText(desc), combinedHit: nameInText(((t || '') + ' ' + desc)), famHit: familyInText(((t || '') + ' ' + desc)) });
      }
      return list;
    };
    (async () => {
      try {
        const fetchHtml = async (q) => (await fetch('https://www.youtube.com/@RobertsSpaceInd/search?query=' + encodeURIComponent(q), { credentials: 'include' })).text();
        // monta o "texto profundo" da watch page: descrição completa + títulos dos CAPÍTULOS + RESUMO por IA.
        // alguns vídeos só citam a nave nos capítulos (ex.: "Introducing the Drake Cutter") ou no resumo.
        const deepText = async (v) => {
          try {
            const h = await (await fetch('https://www.youtube.com/watch?v=' + v.id, { credentials: 'include' })).text();
            let fd = ''; const m = h.match(/"shortDescription":"((?:[^"\\]|\\.)*)"/); if (m) { try { fd = JSON.parse('"' + m[1] + '"'); } catch (e) { fd = m[1]; } }
            const chaps = [...h.matchAll(/"chapterRenderer":\{"title":\{"simpleText":"((?:[^"\\]|\\.)*)"/g)].map(x => { try { return JSON.parse('"' + x[1] + '"'); } catch (e) { return x[1]; } });
            let sum = ''; const sm = h.match(/"expandableMetadataRenderer":\{"header":\{"collapsedTitle":\{"simpleText":"((?:[^"\\]|\\.)*)"/); if (sm) { try { sum = JSON.parse('"' + sm[1] + '"'); } catch (e) { sum = sm[1]; } }
            return (v.title || '') + ' ' + fd + ' ' + chaps.join(' ') + ' ' + sum;
          } catch (e) { return (v.title || ''); }
        };
        let all = extract(await fetchHtml(query));
        let titleM = all.filter(v => v.titleHit && variantOk(v.blob, v.title));           // 1ª prioridade: nome completo da nave no TÍTULO
        // fallback: se nada bate pelo nome completo, busca pelo 1º termo (ainda exige o nome no título)
        if (!titleM.length) {
          const ft = query.split(/\s+/)[0] || '';
          if (ft && ft.toLowerCase() !== query.toLowerCase()) { all = extract(await fetchHtml(ft)); titleM = all.filter(v => v.titleHit && variantOk(v.blob, v.title)); }
        }
        titleM.sort((a, b) => b.ts - a.ts);                 // melhor título primeiro (empate: ordem do YT)
        const descM = all.filter(v => !v.titleHit && v.descHit && variantOk(v.blob, v.title)); // 2ª prioridade: nome na DESCRIÇÃO
        // 3ª prioridade: nome completo espalhado entre TÍTULO + DESCRIÇÃO (ex.: Apollo no título, Medivac/Triage na descrição)
        const combM = all.filter(v => !v.titleHit && !v.descHit && v.combinedHit && variantOk(v.blob, v.title));
        const primary = titleM.concat(descM, combM);        // matches diretos (título/descrição/snippet)
        // ENRIQUECIMENTO: para os demais resultados do topo, abre a watch page e testa o nome também em
        // descrição completa + CAPÍTULOS + RESUMO por IA (ex.: a nave só aparece num capítulo ou no resumo).
        const pid = new Set(primary.map(v => v.id));
        const toCheck = all.filter(v => !pid.has(v.id)).slice(0, 8);
        let extras = [];
        try {
          const texts = await Promise.all(toCheck.map(deepText));
          toCheck.forEach((v, i) => { if (nameInText(texts[i]) && variantOk(texts[i], v.title)) extras.push(v); });
          extras.sort((a, b) => b.ts - a.ts);
        } catch (e) { extras = []; }
        let ordered = primary.concat(extras).slice(0, 8);
        // 4ª prioridade (último recurso): nada casou. Re-busca pelo token mais distintivo (código do modelo)
        // e testa a watch page completa (desc + capítulos + resumo) dos candidatos do topo.
        if (!ordered.length) {
          const first = (query.toLowerCase().split(/\s+/).filter(Boolean)[0]) || '';
          // token mais distintivo p/ re-buscar: código do modelo (palavra com dígito, ex.: "85x") ou o 1º termo.
          // re-buscar só pelo código melhora MUITO o ranking do canal (ex.: "Origin 85X" não acha, mas "85x" traz "The Ships of 2.6" no topo).
          const code = words.find(w => /\d/.test(w));
          const searchTok = code || first;
          let pool = all;
          if (searchTok && searchTok !== query.toLowerCase()) { try { pool = extract(await fetchHtml(searchTok)); } catch (e) {} }
          // candidatos: títulos com o 1º termo primeiro, depois a ordem da busca; testamos a DESCRIÇÃO COMPLETA de cada um
          const byTitle = first ? pool.filter(v => (v.title || '').toLowerCase().indexOf(first) !== -1) : [];
          const seen = {}; const cands = [];
          for (const v of byTitle.concat(pool)) { if (!seen[v.id]) { seen[v.id] = 1; cands.push(v); if (cands.length >= 6) break; } }
          const deep = [];
          try {
            const texts = await Promise.all(cands.map(deepText));
            cands.forEach((v, i) => { if (nameInText(texts[i]) && variantOk(texts[i], v.title)) deep.push(v); });
          } catch (e) {}
          deep.sort((a, b) => b.ts - a.ts);
          ordered = deep.slice(0, 8);
        }
        // 5ª prioridade (família): a variante exata (ex.: C2) não tem vídeo próprio, mas a família tem.
        // Só quando o nome tem código de modelo + palavra real: mostra os vídeos com a palavra da família
        // (ex.: "C2 Hercules" -> vídeos "...Hercules Starlifter", "Labors of Hercules", etc.).
        if (!ordered.length && hasCode && realWords.length) {
          // re-busca pela palavra da família (ex.: "hercules") p/ melhor ranking do canal
          const famTok = realWords.join(' ');
          let fpool = all;
          if (famTok && famTok !== query.toLowerCase()) { try { fpool = extract(await fetchHtml(famTok)); } catch (e) {} }
          ordered = fpool.filter(v => v.famHit && variantOk(v.blob, v.title)).sort((a, b) => b.ts - a.ts).slice(0, 8);
        }
        // sem correspondência em título, descrição, combinados, descrição completa nem família -> não adiciona
        if (!ordered.length) { sendResponse({ success: false, error: 'no matching CIG video' }); return; }
        sendResponse({ success: true, videos: ordered.map(v => ({ id: v.id, title: v.title })) });
      } catch (error) { sendResponse({ success: false, error: error.message }); }
    })();
    return true;
  }

  // Data de publicação de um vídeo (a busca do canal só traz data relativa).
  if (request.action === 'fetchYtDate') {
    fetch('https://www.youtube.com/watch?v=' + request.videoId, { credentials: 'include' })
      .then(r => r.text())
      .then(wh => { const dm = wh.match(/"publishDate":"([^"]+)"/) || wh.match(/itemprop="datePublished"[^>]*content="([^"]+)"/); sendResponse({ success: true, publishDate: dm ? dm[1] : null }); })
      .catch(() => sendResponse({ success: false, publishDate: null }));
    return true;
  }
});

// Comando global de teclado (funciona em qualquer site)
chrome.commands.onCommand.addListener((command) => {
  if (command === 'open-ship-viewer') {
    console.log('🎯 Global keyboard shortcut triggered:', command);
    
    chrome.tabs.query({ active: true, currentWindow: true }, async (tabs) => {
      const currentTab = tabs[0];
      
      if (!currentTab) {
        console.warn('No active tab found');
        return;
      }
      
      const isRSISite = currentTab.url && currentTab.url.includes('robertsspaceindustries.com');
      
      if (isRSISite) {
        // Já está no RSI, enviar mensagem para toggle
        console.log('📍 On RSI site, toggling viewer');
        try {
          await chrome.tabs.sendMessage(currentTab.id, { 
            action: 'toggleViewer' 
          });
        } catch (error) {
          console.warn('Could not send message to tab:', error);
        }
      } else {
        // Não está no RSI, abrir nova aba
        console.log('🌐 Not on RSI site, opening new tab');
        chrome.tabs.create({
          url: 'https://robertsspaceindustries.com?rwx_open_viewer=true'
        });
      }
    });
  }
});