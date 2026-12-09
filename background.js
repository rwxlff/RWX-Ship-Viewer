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
      if (tl.indexOf(w) !== -1 || comp.indexOf(w) !== -1) return true; // substring / acrônimo
      const need = Math.max(4, Math.ceil(w.length * 0.7));
      return tw.some(t => { let k = 0; const n = Math.min(t.length, w.length); while (k < n && t[k] === w[k]) k++; return k >= need; }); // prefixo
    };
    // true se o TEXTO contém o nome completo da nave (todas as palavras significativas presentes)
    const nameInText = (text) => {
      const tl = (text || '').toLowerCase(); const tw = tl.split(/[^a-z0-9]+/).filter(Boolean); const comp = tl.replace(/[^a-z0-9]/g, '');
      if (!sigWords.length) return tl.indexOf(query.toLowerCase()) !== -1;
      return sigWords.every(w => wordHit(tl, comp, tw, w));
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
        list.push({ id, title: t, ts: scoreText((t || '').toLowerCase()), titleHit: nameInText(t), descHit: nameInText(desc) });
      }
      return list;
    };
    (async () => {
      try {
        const fetchHtml = async (q) => (await fetch('https://www.youtube.com/@RobertsSpaceInd/search?query=' + encodeURIComponent(q), { credentials: 'include' })).text();
        let all = extract(await fetchHtml(query));
        let titleM = all.filter(v => v.titleHit);           // 1ª prioridade: nome completo da nave no TÍTULO
        // fallback: se nada bate pelo nome completo, busca pelo 1º termo (ainda exige o nome no título)
        if (!titleM.length) {
          const ft = query.split(/\s+/)[0] || '';
          if (ft && ft.toLowerCase() !== query.toLowerCase()) { all = extract(await fetchHtml(ft)); titleM = all.filter(v => v.titleHit); }
        }
        titleM.sort((a, b) => b.ts - a.ts);                 // melhor título primeiro (empate: ordem do YT)
        const descM = all.filter(v => !v.titleHit && v.descHit); // 2ª prioridade: nome na DESCRIÇÃO
        // sem nome no título nem na descrição -> não adiciona (evita pegar vídeo de outra variante)
        const ordered = titleM.concat(descM).slice(0, 8);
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