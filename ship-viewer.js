// ship-viewer.js - Script principal do RWX Ship Viewer

(function () {
  'use strict';

  // Guarda de execução única NO MUNDO DA PÁGINA: em navegação SPA o content script
  // pode reinjetar este arquivo, o que criaria um segundo modal/botão. A flag do
  // content.js vive em outro mundo JS e não protege aqui, então guardamos no window da página.
  if (window.__rwxShipViewerLoaded) {
    console.log('⚠️ RWX Ship Viewer já carregado nesta página — ignorando reinjeção');
    return;
  }
  window.__rwxShipViewerLoaded = true;

  console.log('🚀 RWX Ship Viewer v2.1 loading...');

  // Listener para mensagens do content script (atalho de teclado)
  window.addEventListener('message', (event) => {
    if (event.source !== window) return;
    
    if (event.data.type === 'OPEN_SHIP_VIEWER' && event.data.source === 'rwx-extension') {
      console.log('📨 Received message to toggle viewer');
      
      // Verificar se está no site RSI
      const isRSISite = window.location.hostname.includes('robertsspaceindustries.com');
      
      if (!isRSISite) {
        console.log('🌐 Not on RSI site, opening in new tab...');
        window.open('https://robertsspaceindustries.com?rwx_open_viewer=true', '_blank');
        return;
      }
      
      // Está no site RSI, toggle viewer
      const tryToggle = () => {
        if (window.RWXShipViewer && typeof window.RWXShipViewer.toggle === 'function') {
          window.RWXShipViewer.toggle();
          console.log('✅ Viewer toggled via keyboard shortcut');
          return true;
        }
        return false;
      };
      
      if (!tryToggle()) {
        setTimeout(() => {
          if (tryToggle()) {
            console.log('✅ Viewer toggled after delay');
          } else {
            console.warn('⚠️ Could not toggle viewer - not loaded yet');
          }
        }, 100);
      }
    }
    
  });

  const API_SHIP_MATRIX = 'https://robertsspaceindustries.com/ship-matrix/index';
  const API_GRAPHQL = 'https://robertsspaceindustries.com/pledge-store/api/upgrade/v2/graphql';
  const CACHE_RSI_PRICES_KEY = 'rwx_rsi_prices_cache_v3';
  const CACHE_DURATION_1H = 60 * 60 * 1000; // 1 hora (promoções alteram preços)
  const CACHE_SHIP_MATRIX_KEY = 'rwx_ship_matrix_cache';
  const CACHE_LOANER_MATRIX_KEY = 'rwx_loaner_matrix_cache';
  const CACHE_DURATION_24H = 24 * 60 * 60 * 1000;

  // Array global para rastrear todos os iframes de vídeo
  let allVideoIframes = [];

  function getCache(key, duration) {
    try {
      const cached = localStorage.getItem(key);
      if (cached) {
        const parsed = JSON.parse(cached);
        const age = Date.now() - parsed.timestamp;
        if (age < duration) {
          console.log(`Using cache for ${key} (valid for ${Math.round((duration - age) / 1000)} seconds)`);
          return parsed.data;
        }
      }
    } catch (e) {
      console.warn('Error loading cache:', e);
    }
    return null;
  }

  function setCache(key, data) {
    try {
      localStorage.setItem(key, JSON.stringify({
        data: data,
        timestamp: Date.now()
      }));
    } catch (e) {
      // quota cheia: remove somente caches de DADOS (rwx_*cache*) e tenta uma única vez de novo
      // NUNCA remove rwx_favorite_ships nem rwx_viewer_settings (preferências do usuário)
      if (e && e.name === 'QuotaExceededError') {
        try {
          Object.keys(localStorage)
            .filter(k => k.startsWith('rwx_') && k.includes('cache') && k !== key)
            .forEach(k => localStorage.removeItem(k));
          localStorage.setItem(key, JSON.stringify({ data, timestamp: Date.now() }));
          console.log('♻️ Cache salvo após limpeza de quota:', key);
          return;
        } catch (e2) {
          // ainda sem espaço (quota tomada pelo próprio site RSI): segue sem cache
          console.warn('Error saving cache (após limpeza):', e2);
          return;
        }
      }
      console.warn('Error saving cache:', e);
    }
  }

  // Loaner Matrix - buscar dinamicamente
  let loanerMatrix = null;

  async function fetchLoanerMatrix() {
    if (loanerMatrix) return loanerMatrix;
    
    // Tentar cache primeiro
    const cached = getCache(CACHE_LOANER_MATRIX_KEY, CACHE_DURATION_24H);
    if (cached) {
      loanerMatrix = cached;
      return loanerMatrix;
    }
    
    try {
      console.log('Fetching Loaner Matrix...');
      
      // Usar postMessage para comunicar com content script
      const html = await new Promise((resolve, reject) => {
        const messageHandler = (event) => {
          if (event.data.type === 'LOANER_MATRIX_RESPONSE') {
            window.removeEventListener('message', messageHandler);
            if (event.data.success) {
              resolve(event.data.html);
            } else {
              reject(new Error(event.data.error || 'Failed to fetch'));
            }
          }
        };
        
        window.addEventListener('message', messageHandler);
        window.postMessage({ type: 'FETCH_LOANER_MATRIX' }, '*');
        
        // Timeout de 10 segundos
        setTimeout(() => {
          window.removeEventListener('message', messageHandler);
          reject(new Error('Timeout fetching loaner matrix'));
        }, 10000);
      });
      
      const parser = new DOMParser();
      const doc = parser.parseFromString(html, 'text/html');
      
      loanerMatrix = {};
      
      // Procurar todas as tabelas
      const tables = doc.querySelectorAll('table');
      let targetTable = null;
      
      for (const table of tables) {
        const headers = table.querySelectorAll('th');
        const headerText = Array.from(headers).map(h => h.textContent.trim().toUpperCase());
        if (headerText.includes('YOUR SHIP') && headerText.includes('OUR LOANER(S)')) {
          targetTable = table;
          break;
        }
      }
      
      if (!targetTable) {
        console.warn('Loaner matrix table not found');
        return loanerMatrix;
      }
      
      const rows = targetTable.querySelectorAll('tbody tr');
      
      rows.forEach(row => {
        const cells = row.querySelectorAll('td');
        if (cells.length >= 2) {
          const shipName = cells[0].textContent.trim();
          const loanersText = cells[1].textContent.trim();
          
          // Processar loaners
          const loaners = loanersText
            .replace(/\n/g, ',')
            .replace(/\sand\s/gi, ',')
            .split(',')
            .map(l => l.trim())
            .filter(l => l && l.length > 0 && l !== 'N/A');
          
          if (loaners.length > 0) {
            loanerMatrix[shipName.toLowerCase()] = loaners;
          }
        }
      });
      
      console.log('Loaner Matrix loaded:', Object.keys(loanerMatrix).length, 'ships');
      setCache(CACHE_LOANER_MATRIX_KEY, loanerMatrix);
      return loanerMatrix;
      
    } catch (error) {
      console.error('Error fetching loaner matrix:', error);
      loanerMatrix = {};
      return loanerMatrix;
    }
  }

  function getLoanersForShip(shipName) {
    if (!loanerMatrix) return [];
    
    const normalized = shipName.toLowerCase().trim();
    
    // Tentar match exato
    if (loanerMatrix[normalized]) {
      return loanerMatrix[normalized];
    }
    
    // Tentar match parcial
    for (const [key, value] of Object.entries(loanerMatrix)) {
      if (key.includes(normalized) || normalized.includes(key)) {
        return value;
      }
    }
    
    return [];
  }

  /* ================= INICIALIZAR UEX API ================= */
  
  let uexAPI = null;
  let uexVehiclesData = null;

  async function initUEXAPI() {
    try {
      // Fonte principal: Star Citizen Wiki (dados extraídos do jogo). UEX fica como fallback.
      if (typeof window.SCWikiVehiclesAPI !== 'undefined') {
        uexAPI = new window.SCWikiVehiclesAPI();
      } else if (typeof window.UEXVehiclesAPI !== 'undefined') {
        console.warn('⚠️ SC Wiki API indisponível — usando UEX como fallback');
        uexAPI = new window.UEXVehiclesAPI();
      } else {
        console.warn('⚠️ Nenhuma API de dados disponível');
        return false;
      }

      uexVehiclesData = await uexAPI.getVehicles();

      console.log('✅ Data API initialized:', uexVehiclesData.length, 'vehicles');
      return true;
    } catch (e) {
      console.error('❌ Error initializing UEX API:', e);
      return false;
    }
  }

  /* ================= UTIL ================= */

  function sleep(ms) {
    return new Promise(r => setTimeout(r, ms));
  }

  function formatPrice(cents, currency = 'USD') {
    if (cents === null || cents === undefined) return '-';
    const dollars = cents / 100;
    
    const rates = {
      'USD': { rate: 1, symbol: '$', suffix: 'USD' },
      'EUR': { rate: 0.92, symbol: '€', suffix: 'EUR' },
      'GBP': { rate: 0.79, symbol: '£', suffix: 'GBP' }
    };
    
    const curr = rates[currency] || rates.USD;
    const converted = dollars * curr.rate;
    return `${curr.symbol}${converted.toFixed(2)} ${curr.suffix}`;
  }

  /* ================= BOTÃO (FUNCIONA EM QUALQUER SITE) ================= */

  // reaproveita o botão existente se o script for injetado mais de uma vez
  let button = document.getElementById('rwx-ship-viewer-button');
  const buttonAlreadyExists = !!button;
  if (!button) {
    button = document.createElement('button');
    button.id = 'rwx-ship-viewer-button';
  }

  // Criar SVG diretamente em JavaScript
  const svg = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
  svg.setAttribute('width', '36');
  svg.setAttribute('height', '36');
  svg.setAttribute('viewBox', '0 0 24 24');
  svg.style.display = 'block';

  const path = document.createElementNS('http://www.w3.org/2000/svg', 'path');
  path.setAttribute('fill', '#40a9ff');
  path.setAttribute('d', 'M11.26 1a.5.5 0 0 0-.494.423l-.406 2.513a.5.5 0 0 1-.306.386l-1.426.585a.505.505 0 0 0-.304.555l.32 1.804a.5.5 0 0 1-.247.523L2.258 11.21a.506.506 0 0 0-.088.82l2.017 1.791c.121.108.286.15.444.114l2.763-.638a.502.502 0 0 1 .61.543l-.862 8.603c-.058.578.74.78.961.244L8.88 20.8a.5.5 0 0 1 .463-.31h5.314a.5.5 0 0 1 .463.31l.777 1.887c.22.536 1.02.334.961-.244l-.862-8.603a.502.502 0 0 1 .61-.543l2.763.638a.5.5 0 0 0 .444-.114l2.017-1.792a.506.506 0 0 0-.088-.82L15.603 7.79a.5.5 0 0 1-.247-.523l.32-1.804a.505.505 0 0 0-.304-.555l-1.426-.585a.5.5 0 0 1-.306-.386l-.406-2.513A.5.5 0 0 0 12.74 1zm1.97 13.968c.24 0 .446.171.492.408l.525 2.727c.06.312-.177.6-.492.6h-3.51a.503.503 0 0 1-.492-.6l.525-2.727a.5.5 0 0 1 .492-.408z');

  svg.appendChild(path);

  if (!buttonAlreadyExists) {
  button.appendChild(svg);

  Object.assign(button.style, {
    position: 'fixed',
    zIndex: '999999',
    height: "48px",
    width: "48px",
    padding: '5px 3px 3px',
    background: '#143A52',
    color: '#fff',
    border: '2px solid rgba(111, 178, 220, 0.3)',
    borderRadius: '4px',
    cursor: 'pointer',
    fontSize: '14px',
    fontWeight: 'bold',
    boxShadow: '0 4px 12px rgba(0,0,0,.5)',
    transition: 'all 0.3s',
    display: 'flex',
    alignItems: 'normal',
    justifyContent: 'center'
  });

  button.onmouseenter = () => {
    button.style.background = '#1E577B';
    button.style.transform = 'scale(1.05)';
  };
  button.onmouseleave = () => {
    button.style.background = '#143A52';
    button.style.transform = 'scale(1)';
  };

    // nasce oculto: o INIT_BUTTON_STATE define a visibilidade conforme o estado salvo
    button.style.display = 'none';
    document.body.appendChild(button);
    console.log('✅ Floating button created');
  } else {
    console.log('⚠️ Floating button already exists, reusing it');
  }

  // Remove botões órfãos de versões ANTIGAS da própria RWX (usavam <img> e não tinham id).
  // Assinatura exclusiva: <img> com o ícone Orion da extensão. Não afeta outras extensões.
  try {
    document.querySelectorAll('button').forEach(b => {
      if (b === button || b.id === 'rwx-ship-viewer-button') return;
      const img = b.querySelector('img');
      if (img && img.src && img.src.includes('orion-v3/icons/vehicle-8c461392')) {
        b.remove();
        console.log('🧹 Botão RWX de versão antiga removido');
      }
    });
  } catch (e) { /* ignora */ }

  // Listener para toggle e posição do botão via postMessage
  window.addEventListener('message', (event) => {
    if (event.source !== window) return;
    
    if (event.data.type === 'INIT_BUTTON_STATE') {
      const btn = document.getElementById('rwx-ship-viewer-button');
      if (btn && event.data.enabled !== undefined) {
        btn.style.display = event.data.enabled ? 'flex' : 'none';
        console.log('📍 Initial button state set:', event.data.enabled);
      }
    }

    if (event.data.type === 'TOGGLE_FLOATING_BUTTON') {
      const enabled = event.data.enabled;
      button.style.display = enabled ? 'flex' : 'none';
      console.log('Floating button visibility changed:', enabled);
    }
    
    if (event.data.type === 'UPDATE_BUTTON_ACTION') {
      buttonAction = event.data.buttonAction || 'viewer';
      console.log('Button action updated:', buttonAction);
    }

    if (event.data.type === 'UPDATE_BUTTON_POSITION') {
      const position = event.data.position;
      
      // Limpar posições anteriores
      button.style.top = '';
      button.style.bottom = '';
      button.style.left = '';
      button.style.right = '';
      
      // Aplicar nova posição
      switch(position.corner) {
        case 'bottom-right':
          button.style.bottom = `${position.y}px`;
          button.style.right = `${position.x}px`;
          break;
        case 'bottom-left':
          button.style.bottom = `${position.y}px`;
          button.style.left = `${position.x}px`;
          break;
        case 'top-right':
          button.style.top = `${position.y}px`;
          button.style.right = `${position.x}px`;
          break;
        case 'top-left':
          button.style.top = `${position.y}px`;
          button.style.left = `${position.x}px`;
          break;
      }
      
      console.log('Button position updated:', position);
    }
  });

  /* ================= MODAL ================= */

  const overlay = document.createElement('div');
  overlay.id = 'rwx-modal-overlay';
  Object.assign(overlay.style, {
    position: 'fixed',
    inset: '0',
    background: 'rgba(0, 15, 26, 0.50)',
    zIndex: '99998',
    display: 'none',
    backdropFilter: 'blur(2px)'
  });

  const modal = document.createElement('div');
  modal.id = 'rwx-modal-container';
  Object.assign(modal.style, {
    position: 'absolute',
    top: '3%',
    left: '50%',
    transform: 'translateX(-50%)',
    width: '90%',
    maxWidth: '1200px',
    height: '90%',
    display: 'flex',
    flexDirection: 'column',
    background: 'url(https://cdn.robertsspaceindustries.com/static/orion/images/store/asset-background-variant-2.png), linear-gradient(45deg, #0a1e2e 0%, #0d2438 100%)', // Gradiente azul RSI
    color: '#e0f3ff',
    borderRadius: '4px',
    padding: '20px',
    overflow: 'hidden',
    fontFamily: '"Electrolize", Arial, sans-serif',
    boxShadow: '0 8px 32px rgba(0, 0, 0, 0.8), 0 0 0 1px rgba(64, 169, 255, 0.3)',
    border: '1px solid rgba(64, 169, 255, 0.1)',
    backgroundRepeat: 'no-repeat, no-repeat',
    backgroundSize: 'cover, cover',
    backgroundPosition: 'center, center',
    backgroundBlendMode: 'screen'
  });

  const header = document.createElement('div');
  Object.assign(header.style, {
    display: 'flex',
    flexShrink: '0',
    justifyContent: 'space-between',
    alignItems: 'center',
    marginBottom: '15px',
    paddingBottom: '15px',
    borderBottom: '2px solid rgba(64, 169, 255, 0.4)'
  });

  const title = document.createElement('h2');
  title.innerHTML = '<img src="https://cdn.robertsspaceindustries.com/orion-v3/icons/vehicle-8c461392.svg" style="width:32px; height:32px; vertical-align:middle; margin-right:10px; filter: brightness(0) saturate(100%) invert(65%) sepia(16%) saturate(1249%) hue-rotate(155deg) brightness(93%) contrast(90%);" />RWX Ship Viewer';
  title.style.margin = '0';
  title.style.color = '#40a9ff';
  title.style.textShadow = '0 0 10px rgba(64, 169, 255, 0.5)';
  title.style.fontWeight = 'bold';
  title.style.display = 'flex';
  title.style.alignItems = 'center';

  const controls = document.createElement('div');
  controls.style.display = 'flex';
  controls.style.gap = '10px';
  controls.style.alignItems = 'center';

  // indicador da última atualização de preços (alimentado pelo atualizador periódico)
  const lastUpdateLabel = document.createElement('span');
  lastUpdateLabel.id = 'rwx-last-update';
  Object.assign(lastUpdateLabel.style, {
    color: '#88c0d0',
    fontSize: '11px',
    opacity: '0.8',
    whiteSpace: 'nowrap'
  });
  controls.appendChild(lastUpdateLabel);

  const closeBtn = document.createElement('button');
  closeBtn.textContent = '✖';
  Object.assign(closeBtn.style, {
    background: 'linear-gradient(135deg, #c62828 0%, #b71c1c 100%)',
    color: '#fff',
    border: '1px solid rgba(198, 40, 40, 0.5)',
    fontSize: '18px',
    width: '32px',
    height: '32px',
    borderRadius: '4px',
    cursor: 'pointer',
    fontWeight: 'bold',
    transition: 'all 0.3s',
    boxShadow: '0 2px 8px rgba(198, 40, 40, 0.3)'
  });

  closeBtn.onmouseenter = () => {
    closeBtn.style.background = 'linear-gradient(135deg, #d32f2f 0%, #c62828 100%)';
    closeBtn.style.boxShadow = '0 4px 12px rgba(198, 40, 40, 0.5)';
  };
  closeBtn.onmouseleave = () => {
    closeBtn.style.background = 'linear-gradient(135deg, #c62828 0%, #b71c1c 100%)';
    closeBtn.style.boxShadow = '0 2px 8px rgba(198, 40, 40, 0.3)';
  };

  controls.appendChild(closeBtn);
  header.appendChild(title);
  header.appendChild(controls);

  const content = document.createElement('div');
  Object.assign(content.style, {
    flex: '1',
    minHeight: '0',
    display: 'flex',
    flexDirection: 'column',
    overflow: 'hidden',
    position: 'relative'
  });

  modal.appendChild(header);
  modal.appendChild(content);
  overlay.appendChild(modal);
  document.body.appendChild(overlay);
  rwxInstallGlobalTips(overlay); // tooltips personalizadas em toda a UI do modal

  // ========== PROTEÇÃO DE ESTILOS ==========
  const protectionStyleId = 'rwx-protection-styles';
  const oldProtectionStyle = document.getElementById(protectionStyleId);
  if (oldProtectionStyle) oldProtectionStyle.remove();

  const protectionStyle = document.createElement('style');
  protectionStyle.id = protectionStyleId;
  protectionStyle.textContent = `
    #rwx-modal-overlay {
      font-family: "Electrolize", Arial, sans-serif !important;
      font-size: 14px !important;
      line-height: 1.5 !important;
      letter-spacing: normal !important;
      text-transform: none !important;
    }

    /* barra de rolagem fina e discreta no padrão do projeto (tabela, galerias, selects, menus...) */
    #rwx-modal-overlay *, .rwx-holo-select-panel {
      scrollbar-width: thin;
      scrollbar-color: rgba(64,169,255,0.4) transparent;
    }
    #rwx-modal-overlay *::-webkit-scrollbar, .rwx-holo-select-panel::-webkit-scrollbar { width: 6px; height: 6px; }
    #rwx-modal-overlay *::-webkit-scrollbar-track, .rwx-holo-select-panel::-webkit-scrollbar-track { background: transparent; }
    #rwx-modal-overlay *::-webkit-scrollbar-thumb, .rwx-holo-select-panel::-webkit-scrollbar-thumb { background: rgba(64,169,255,0.35); border-radius: 3px; }
    #rwx-modal-overlay *::-webkit-scrollbar-thumb:hover, .rwx-holo-select-panel::-webkit-scrollbar-thumb:hover { background: rgba(64,169,255,0.6); }

    #rwx-modal-overlay *:not(h4):not(h5) {
      font-family: inherit !important;
      letter-spacing: normal !important;
      text-transform: none !important;
    }

    #rwx-modal-overlay h1,
    #rwx-modal-overlay h2,
    #rwx-modal-overlay h3,
    #rwx-modal-overlay h4,
    #rwx-modal-overlay h5,
    #rwx-modal-overlay h6,
    #rwx-modal-overlay p,
    #rwx-modal-overlay span,
    #rwx-modal-overlay div,
    #rwx-modal-overlay label,
    #rwx-modal-overlay td,
    #rwx-modal-overlay th,
    #rwx-modal-overlay input,
    #rwx-modal-overlay select,
    #rwx-modal-overlay button,
    #rwx-modal-overlay a {
      text-transform: none !important;
      vertical-align: middle !important;
    }

    #rwx-modal-overlay h2 {
      font-size: 18px !important;
    }

    #rwx-modal-overlay h4 {
      font-size: 15px !important;
      font-family: univia-pro, arial, sans-serif !important;
      color: #ffffff !important;
    }

    #rwx-modal-overlay h5 {
      font-size: 12px !important;
    }

    #rwx-modal-overlay p,
    #rwx-modal-overlay span,
    #rwx-modal-overlay div,
    #rwx-modal-overlay label,
    #rwx-modal-overlay td,
    #rwx-modal-overlay th {
      font-size: 12px !important;
    }

    #rwx-modal-overlay input,
    #rwx-modal-overlay select,
    #rwx-modal-overlay button {
      font-size: 12px !important;
    }

    #rwx-modal-overlay table {
      font-size: 12px !important;
    }

    #rwx-modal-overlay strong,
    #rwx-modal-overlay b {
      font-weight: bold !important;
    }

    #rwx-modal-overlay a {
      text-decoration: none !important;
    }

    #rwx-modal-overlay option {
      background: #0f3552 !important;
      color: #fff !important;
      padding: 8px !important;
      font-size: 11px !important;
    }

    #rwx-modal-overlay option:hover {
      background: #1a4a6f !important;
      color: #40a9ff !important;
    }

    #rwx-modal-overlay option:checked {
      background: #40a9ff !important;
      color: #fff !important;
    }

    /* texto da janela não-selecionável: evita selecionar ao segurar e arrastar a tabela na horizontal */
    #rwx-modal-overlay {
      -webkit-user-select: none !important;
      -moz-user-select: none !important;
      -ms-user-select: none !important;
      user-select: none !important;
    }
    /* exceção: campos de entrada (filtro de busca, etc.) continuam selecionáveis/editáveis */
    #rwx-modal-overlay input,
    #rwx-modal-overlay textarea,
    #rwx-modal-overlay select,
    #rwx-modal-overlay [contenteditable="true"] {
      -webkit-user-select: text !important;
      -moz-user-select: text !important;
      -ms-user-select: text !important;
      user-select: text !important;
    }
  `;

  document.head.appendChild(protectionStyle);

  // Função para fechar o viewer
  const closeViewer = () => {
    // destrói o painel 3D compartilhado (libera o contexto WebGL e descarrega o iframe da RSI)
    try { rwxHolo.destroy(); } catch (e) {}
    overlay.style.display = 'none';
    console.log('❌ Viewer closed');
  };

  // Função para abrir o viewer
  const openViewer = () => {
    overlay.style.display = 'block';
    console.log('✅ Viewer opened');
  };

  // Função toggle
  const toggleViewer = () => {
    if (overlay.style.display === 'block') {
      closeViewer();
    } else {
      openViewer();
    }
  };

  closeBtn.onclick = closeViewer;
  // fecha apenas com Esc ou pelo botão fechar — clicar fora (no overlay) NÃO fecha mais

  // Fechar com ESC
  document.addEventListener('keydown', (e) => {
    if (e.key === 'Escape' && overlay.style.display === 'block') {
      e.preventDefault();
      closeViewer();
      console.log('❌ Viewer closed with ESC key');
    }
  });

  // ação configurável do botão flutuante (o keybind SEMPRE abre o viewer)
  let buttonAction = 'viewer';

  // Aplica as opções padrão no popup Upgrades após ele abrir:
  // seleciona "All ships" e coloca ambos os "Sort by" em "Highest price".
  // Faz poll porque os controles do widget (React) renderizam de forma assíncrona.
  function applyUpgradeDefaults() {
    let tries = 0;
    const timer = setInterval(() => {
      tries++;
      let done = true;

      // "All ships": clica no label do radio se ainda não estiver marcado
      const allShips = document.querySelector('input[type="radio"][id="shipOwnership-1"]');
      if (allShips) {
        if (!allShips.checked) {
          const label = document.querySelector('label[for="shipOwnership-1"]');
          (label || allShips).click();
          done = false; // confirma na próxima passada
        }
      } else {
        done = false; // ainda não renderizou
      }

      // "Sort by": para cada lado (From/To), clica se estiver em "Lowest"
      const sorts = document.querySelectorAll('.DualSortOptions');
      if (sorts.length >= 2) {
        sorts.forEach(el => {
          if (/Lowest/i.test(el.textContent || '')) { el.click(); done = false; }
        });
      } else {
        done = false; // aguarda os dois lados renderizarem
      }

      if (done || tries >= 20) {
        clearInterval(timer);
        console.log('🛒 Opções do Upgrade aplicadas (All ships + Highest price)');
      }
    }, 150);
  }

  // Quando o menu de Upgrades não pode ser aberto na página atual, vai primeiro para o
  // carrinho (que tem o menu "All Products") e abre o Upgrades automaticamente ao carregar.
  const CART_UPGRADES_URL = 'https://robertsspaceindustries.com/en/store/pledge/cart?rwx_open_upgrades=true';
  function goToCartThenUpgrades() {
    // já no carrinho e o menu ainda não apareceu: não renavega (evita loop)
    if (/\/store\/pledge\/cart/.test(window.location.pathname)) {
      console.warn('⚠️ Menu de Upgrades indisponível mesmo no carrinho — abortando para evitar loop');
      return;
    }
    console.log('🛒 Indo para o carrinho antes de abrir o Upgrades');
    window.location.href = CART_UPGRADES_URL;
  }

  // Abre a janela oficial de Upgrades da RSI simulando o clique no menu.
  // O menu "All Products" é renderizado sob demanda, então é preciso abri-lo antes.
  function openRSIUpgrades() {
    // localiza o link "Upgrades" dentro do dropdown já renderizado
    const findUpgradesLink = () =>
      [...document.querySelectorAll('[data-cy-id="__navigation-sub-item"]')].find(a =>
        a.querySelector('.m-navigationSubItem__labelText')?.textContent?.trim() === 'Upgrades'
      );

    // localiza o botão que abre o dropdown "All Products"
    const findAllProductsTrigger = () =>
      [...document.querySelectorAll('button, a, [role="button"]')].find(el => {
        const txt = (el.textContent || '').trim().toUpperCase();
        return txt === 'ALL PRODUCTS' || txt.startsWith('ALL PRODUCTS');
      });

    // já aberto? clica direto
    let link = findUpgradesLink();
    if (link) { link.click(); console.log('🛒 RSI Upgrades aberto (menu já visível)'); applyUpgradeDefaults(); return; }

    const trigger = findAllProductsTrigger();
    if (!trigger) {
      console.warn('⚠️ Botão "All Products" não encontrado — indo para o carrinho');
      goToCartThenUpgrades();
      return;
    }

    // abre o dropdown e aguarda o item renderizar (poll de até ~1,5s)
    trigger.click();
    let tries = 0;
    const timer = setInterval(() => {
      tries++;
      const l = findUpgradesLink();
      if (l) {
        clearInterval(timer);
        l.click();
        console.log('🛒 RSI Upgrades aberto via menu');
        applyUpgradeDefaults();
        // fecha o dropdown para não deixar o menu aberto atrás do modal
        setTimeout(() => {
          const stillOpen = findUpgradesLink();
          if (stillOpen) trigger.click();
        }, 100);
      } else if (tries >= 15) {
        clearInterval(timer);
        console.warn('⚠️ "Upgrades" não apareceu no menu — indo para o carrinho');
        goToCartThenUpgrades();
      }
    }, 100);
  }

  // Preenche um campo de busca do modal de Upgrades (lado 'to' = direita / 'from' = esquerda).
  // React controla o input, então usa o setter nativo + InputEvent para o widget detectar.
  function _rwxFillUpgradeField(side, name, tries) {
    tries = tries || 0;
    const inp = document.querySelector('.ShipSelector.' + side + ' input.Input__field') || document.querySelector('.ShipSelector.' + side + ' input[type="search"]');
    if (!inp) { if (tries < 40) setTimeout(() => _rwxFillUpgradeField(side, name, tries + 1), 150); return; } // aguarda renderizar
    try {
      inp.focus();
      const setter = Object.getOwnPropertyDescriptor(window.HTMLInputElement.prototype, 'value').set;
      setter.call(inp, name);
      inp.dispatchEvent(new InputEvent('input', { bubbles: true, data: name, inputType: 'insertText' }));
      console.log('🛒 RSI Upgrades (' + side + ') filtrado por:', name);
    } catch (e) { console.warn('⚠️ RWX: não consegui preencher o filtro de Upgrades:', e); }
  }
  function rwxFillUpgradeTo(name) { _rwxFillUpgradeField('to', name); try { sessionStorage.removeItem('rwx_upgrade_ship'); } catch (e) { } }
  function rwxFillUpgradeFrom(name) { _rwxFillUpgradeField('from', name); try { sessionStorage.removeItem('rwx_upgrade_from'); } catch (e) { } }
  // garante "All ships" no lado From (senão a busca cobre só as naves possuídas)
  function rwxEnsureAllShipsFrom(tries) {
    tries = tries || 0;
    const from = document.querySelector('.ShipSelector.from');
    const all = from && from.querySelector('input[id="shipOwnership-1"]');
    if (!all) { if (tries < 30) setTimeout(() => rwxEnsureAllShipsFrom(tries + 1), 150); return; }
    if (!all.checked) { const lbl = from.querySelector('label[for="shipOwnership-1"]'); (lbl || all).click(); }
  }
  // Abre o RSI Upgrades filtrando pela nave (campo "To"); se já aberto, só troca o filtro.
  function rwxOpenUpgradesForShip(name) {
    if (!name) return;
    try { sessionStorage.setItem('rwx_upgrade_ship', name); } catch (e) { } // sobrevive a um possível redirect ao carrinho
    if (document.querySelector('.ShipSelector.to input')) { rwxFillUpgradeTo(name); return; } // já aberto
    const hasStoreMenu = /\/(pledge|store)(\/|$|\?)/.test(window.location.pathname);
    if (hasStoreMenu) {
      openRSIUpgrades();
      rwxFillUpgradeTo(name); // o poll do fill aguarda o campo aparecer
    } else {
      window.location.href = CART_UPGRADES_URL + '&rwx_upgrade_ship=' + encodeURIComponent(name);
    }
  }
  // Abre a CCU: nave notificada (warbond) no "To" (direita) e a nave-fonte no "From" (esquerda).
  function rwxOpenUpgradesCCU(toName, fromName) {
    if (!toName) return;
    try { sessionStorage.setItem('rwx_upgrade_ship', toName); if (fromName) sessionStorage.setItem('rwx_upgrade_from', fromName); } catch (e) { }
    const apply = () => { rwxEnsureAllShipsFrom(); rwxFillUpgradeTo(toName); if (fromName) rwxFillUpgradeFrom(fromName); };
    if (document.querySelector('.ShipSelector.to input')) { apply(); return; } // já aberto
    const hasStoreMenu = /\/(pledge|store)(\/|$|\?)/.test(window.location.pathname);
    if (hasStoreMenu) { openRSIUpgrades(); apply(); }
    else { window.location.href = CART_UPGRADES_URL + '&rwx_upgrade_ship=' + encodeURIComponent(toName) + (fromName ? '&rwx_upgrade_from=' + encodeURIComponent(fromName) : ''); }
  }

  // ====== Galeria de fotos a partir da página oficial da nave na RSI ======
  // A página da nave (ship.url) é mesma origem, então o fetch funciona sem CORS. As imagens
  // vêm num JSON embutido com barras escapadas; cada imagem tem vários tamanhos (mesmo token).
  const _rwxPhotoCache = new Map(); // shipUrl -> Promise<string[]>
  // Galeria COMPLETA da wiki (starcitizen.tools) via API do MediaWiki: imagens da página da nave
  // (concept art, in-game, whitebox, etc.), sem ícones/UI, resolvidas em alta (1920px webp).
  function rwxFetchWikiPhotos(shipName) {
    if (!shipName) return Promise.resolve([]);
    const base = 'https://starcitizen.tools/api.php';
    // extrai [{file, section}] da seção ==Gallery== do wikitext (modo <tabber> com abas nomeadas,
    // ou {{gallery}}/<gallery> simples). A seção vira a "tag" exibida (Official/In-game/Whitebox/Concepts).
    const parseGallery = (wt) => {
      const gm = wt.match(/==+\s*Gallery\s*==+([\s\S]*?)(?:\n==[^=]|\n==\s|$)/i);
      if (!gm) return []; const sec = gm[1]; const items = [];
      const add = (section, body) => body.split('\n').forEach(line => { const f = line.replace(/^\s*\|/, '').split('|')[0].trim(); if (/\.(jpe?g|png|webp|gif)$/i.test(f)) items.push({ file: f, section: section || 'Gallery' }); });
      const tab = sec.match(/<tabber>([\s\S]*?)<\/tabber>/i);
      if (tab) { tab[1].split(/\|-\|/).forEach(block => { const nm = block.match(/^\s*([^=\n|]+?)\s*=/); const g = block.match(/\{\{\s*gallery([\s\S]*?)\}\}/i); if (g) add(nm ? nm[1].trim() : '', g[1]); }); return items; }
      let m; const gRe = /\{\{\s*gallery([\s\S]*?)\}\}/gi; while ((m = gRe.exec(sec))) add('Gallery', m[1]);
      const xg = sec.match(/<gallery[^>]*>([\s\S]*?)<\/gallery>/i); if (xg) add('Gallery', xg[1]);
      return items;
    };
    // normaliza o nome da seção da wiki para um rótulo curto de tag
    const tagOf = (s) => { const t = (s || '').toLowerCase(); if (/concept/.test(t)) return 'Concepts'; if (/in.?game|gameplay/.test(t)) return 'In-game'; if (/white ?box|grey ?box|gray ?box/.test(t)) return 'Whitebox'; if (/official|render|promo|screenshot|artwork/.test(t)) return 'Official'; return (s && s !== 'Gallery') ? s : null; };
    const key = (n) => n.replace(/^File:/i, '').replace(/ /g, '_').toLowerCase();
    return (async () => {
      try {
        // 1) wikitext -> estrutura da galeria (seções nomeadas)
        const pr = await fetch(base + '?action=parse&prop=wikitext&format=json&origin=*&redirects=1&page=' + encodeURIComponent(shipName)).then(r => r.json());
        let items = [];
        if (pr.parse && pr.parse.wikitext && pr.parse.wikitext['*']) items = parseGallery(pr.parse.wikitext['*']);
        // fallback: página sem galeria estruturada -> todas as imagens da página (sem tag)
        if (!items.length) {
          const ir = await fetch(base + '?action=parse&prop=images&format=json&origin=*&redirects=1&page=' + encodeURIComponent(shipName)).then(r => r.json());
          if (!ir.parse || !ir.parse.images) return [];
          const bad = /\.svg$|logo|placeholder|_?icon_?|commons|wiki\.png|ui[_-]|button|flag_|stub|arrow/i;
          items = ir.parse.images.filter(n => /\.(jpe?g|png|webp)$/i.test(n) && !bad.test(n)).slice(0, 120).map(n => ({ file: n, section: null }));
        }
        if (!items.length) return [];
        // 2) resolve URLs em alta (1920px) via imageinfo, em lotes de 50; preserva ordem e tag
        const map = {};
        for (let i = 0; i < items.length; i += 50) {
          const batch = items.slice(i, i + 50);
          const q = await fetch(base + '?action=query&format=json&origin=*&prop=imageinfo&iiprop=url&iiurlwidth=1920&titles=' + encodeURIComponent(batch.map(it => 'File:' + it.file).join('|'))).then(r => r.json());
          const pages = (q.query && q.query.pages) || {};
          Object.keys(pages).forEach(k => { const p = pages[k]; if (p.imageinfo && p.imageinfo[0]) map[key(p.title)] = p.imageinfo[0].thumburl || p.imageinfo[0].url; });
        }
        const out = [], seen = new Set();
        items.forEach(it => { const u = map[key(it.file)]; if (u && !seen.has(u)) { seen.add(u); out.push({ url: u, tag: tagOf(it.section) }); } });
        return out;
      } catch (e) { return []; }
    })();
  }

  // Componentes/hardpoints da wiki starcitizen.tools — fallback para naves em conceito, cujo loadout
  // não existe na API star-citizen.wiki. Lê os templates {{Vehicle avionics|systems|propulsion|
  // thrusters|weaponry}} (parâmetros planos: radar1size, powerplant1name, weapon1size,
  // turret1weapon1size…) e devolve { hardpoints:[{category,type,size,item,manufacturer,grade}] },
  // no MESMO formato de uexAPI.getComponentsByName, para reaproveitar o renderizador existente.
  const _rwxWikiCompCache = new Map();
  function rwxFetchWikiComponents(shipName) {
    if (!shipName) return Promise.resolve(null);
    if (_rwxWikiCompCache.has(shipName)) return _rwxWikiCompCache.get(shipName);
    const base = 'https://starcitizen.tools/api.php';
    const p = (async () => {
      try {
        const j = await fetch(base + '?action=parse&prop=wikitext&format=json&origin=*&redirects=1&page=' + encodeURIComponent(shipName)).then(r => r.json());
        if (!j.parse || !j.parse.wikitext || !j.parse.wikitext['*']) return null;
        const wt = j.parse.wikitext['*'];
        // extrai o bloco {{Vehicle <nome> ...}} (aceita com/sem espaço: "Vehicle avionics" / "VehicleAvionics")
        const block = (name) => { const i = wt.search(new RegExp('\\{\\{Vehicle ?' + name, 'i')); if (i < 0) return ''; let d = 0, k = i; for (; k < wt.length; k++) { if (wt[k] === '{' && wt[k + 1] === '{') { d++; k++; } else if (wt[k] === '}' && wt[k + 1] === '}') { d--; k++; if (d === 0) { k++; break; } } } return wt.slice(i, k); };
        const params = (blk) => { const m = {}; blk.replace(/\|\s*([a-z0-9]+)\s*=\s*([^\n|}]*)/gi, (_, key, v) => { m[key.toLowerCase()] = v.trim(); return _; }); return m; };
        const P = Object.assign({}, params(block('avionics')), params(block('systems')), params(block('propulsion')), params(block('thrusters')), params(block('weaponry')));
        const mfr = (v) => (v && !/^tbd$/i.test(v)) ? v : '';           // "TBD" da wiki = sem fabricante
        const acc = []; const pushN = (n, o) => { for (let i = 0; i < n; i++) acc.push(o); };
        // prefixo plano -> categoria exibida (quantidade = <prefixo><N>quantity, expandida p/ o agregador contar)
        const simple = [['weapon', 'Weapons'], ['shieldgenerator', 'Shields'], ['powerplant', 'Power Plants'], ['cooler', 'Coolers'], ['quantumdrive', 'Quantum Drive'], ['radar', 'Radar'], ['mainthruster', 'Thrusters'], ['maneuverthruster', 'Thrusters'], ['manueverthruster', 'Thrusters'], ['missilerack', 'Missiles'], ['fuelintake', 'Fuel'], ['fueltank', 'Fuel'], ['quantumfueltank', 'Fuel']];
        simple.forEach(([pre, cat]) => { for (let n = 1; n <= 40; n++) { const nm = P[pre + n + 'name'], sz = P[pre + n + 'size']; if (nm == null && sz == null) continue; const q = parseInt(P[pre + n + 'quantity'] || '1', 10) || 1; pushN(q, { category: cat, type: nm || cat, size: (sz != null ? sz : ''), item: nm || '', manufacturer: mfr(P[pre + n + 'manufacturer']), grade: '' }); } });
        // armas de torre (aninhadas): total = (qtd de torres) × (qtd do canhão na torre) -> Weapons
        for (let t = 1; t <= 20; t++) { const tq = parseInt(P['turret' + t + 'quantity'] || '0', 10); if (!tq && P['turret' + t + 'name'] == null) continue; const tc = parseInt(P['turret' + t + 'weaponcount'] || '0', 10); for (let w = 1; w <= (tc || 8); w++) { const nm = P['turret' + t + 'weapon' + w + 'name'], sz = P['turret' + t + 'weapon' + w + 'size']; if (nm == null && sz == null) continue; const wq = parseInt(P['turret' + t + 'weapon' + w + 'quantity'] || '1', 10) || 1; pushN((tq || 1) * wq, { category: 'Weapons', type: nm || 'Weapon', size: (sz != null ? sz : ''), item: nm || '', manufacturer: mfr(P['turret' + t + 'weapon' + w + 'manufacturer']), grade: '' }); } }
        return acc.length ? { hardpoints: acc, wiki: true } : null;
      } catch (e) { return null; }
    })();
    _rwxWikiCompCache.set(shipName, p);
    return p;
  }

  // Seção "Development" da wiki starcitizen.tools: intro + timeline (data/evento). Remove as
  // referências numeradas (<ref>) mas mantém os links do texto. Retorna { intro, events:[{date,html}] }
  // com os eventos em ordem cronológica (o render inverte p/ mostrar o mais recente no topo).
  const _rwxWikiDevCache = new Map();
  function rwxFetchWikiDevelopment(shipName) {
    if (!shipName) return Promise.resolve(null);
    if (_rwxWikiDevCache.has(shipName)) return _rwxWikiDevCache.get(shipName);
    const base = 'https://starcitizen.tools/api.php';
    // wikitext -> HTML seguro: tira <ref>, escapa HTML, converte [[links]]/[url txt] e negrito/itálico
    const wiki2html = (s) => {
      s = s.replace(/<ref[^>]*\/>/gi, '').replace(/<ref[^>]*>[\s\S]*?<\/ref>/gi, '');
      s = s.replace(/\{\{\s*Alpha\s*\|\s*([^}|]+)\}\}/gi, 'Alpha $1'); // badge de versão -> texto
      s = s.replace(/\{\{[^{}]*\}\}/g, '');                            // remove outros templates residuais
      s = s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
      s = s.replace(/\[\[([^\]|]+)(?:\|([^\]]+))?\]\]/g, (m, p, t) => { const h = 'https://starcitizen.tools/' + encodeURI(p.trim().replace(/ /g, '_')); return `<a href="${h}" target="_blank" rel="noopener" style="color:#40a9ff;text-decoration:none;">${(t || p).trim()}</a>`; });
      s = s.replace(/\[(https?:\/\/[^\s\]]+)\s+([^\]]+)\]/g, (m, u, t) => `<a href="${u}" target="_blank" rel="noopener" style="color:#40a9ff;text-decoration:none;">${t.trim()}</a>`);
      s = s.replace(/'''(.+?)'''/g, '<strong>$1</strong>').replace(/''(.+?)''/g, '<em>$1</em>');
      return s.replace(/\s+([.,;:])/g, '$1').trim();
    };
    // lê linhas de uma wikitable (pula o cabeçalho com "!" e o fechamento) -> [[cel1, cel2...], ...]
    const tableRows = (tableStr) => {
      const rows = [];
      tableStr.replace(/\n\|\}[\s\S]*$/, '').split(/\n\|-/).forEach(row => {
        const cells = row.split(/\n\|/).map(x => x.trim()).filter(Boolean);
        // descarta o 1º bloco (cabeçalho "{| class=..." / linhas "!Col") que não tem células de dados
        if (cells.length && !/^\{\||^!/.test(cells[0])) rows.push(cells);
      });
      return rows;
    };
    const p = (async () => {
      try {
        const j = await fetch(base + '?action=parse&prop=wikitext&format=json&origin=*&redirects=1&page=' + encodeURIComponent(shipName)).then(r => r.json());
        if (!j.parse || !j.parse.wikitext || !j.parse.wikitext['*']) return null;
        const page = j.parse.title || shipName;
        const wt = j.parse.wikitext['*'];
        const di = wt.search(/==+\s*Development\s*==+/i); if (di < 0) return null;
        let sec = wt.slice(di); const nx = sec.search(/\n==[^=]/); if (nx > 0) sec = sec.slice(0, nx);
        sec = sec.replace(/==+\s*Development\s*==+/i, '');
        // intro = apenas o texto ANTES de qualquer tabber/template/tabela (algumas naves não têm intro)
        const cuts = [sec.search(/<tabber>/i), sec.search(/\{\{\s*Timeline/i), sec.search(/\{\|/)].filter(x => x >= 0);
        const intro = wiki2html(sec.slice(0, cuts.length ? Math.min.apply(null, cuts) : sec.length).trim());
        // timeline: a tabela class="timeline" (esteja ela dentro de <tabber> ou solta na seção)
        const timeline = [];
        const tlTbl = sec.match(/\{\|[^\n]*timeline[\s\S]*?\n\|\}/i);
        if (tlTbl) tableRows(tlTbl[0]).forEach(c => { if (/^\d{4}/.test(c[0])) timeline.push({ date: c[0], html: wiki2html(c.slice(1).join(' ')) }); });
        // credits (opcional): tabela da aba "Credits =" (colunas Papel / Contribuidores)
        const credits = [];
        const cr = sec.match(/\|-\|\s*Credits\s*=([\s\S]*?)(?:<\/tabber>|\n\|-\|)/i);
        if (cr) { const crTbl = cr[1].match(/\{\|[\s\S]*?\n\|\}/); if (crTbl) tableRows(crTbl[0]).forEach(c => { if (c.length >= 2) credits.push({ role: wiki2html(c[0]), html: wiki2html(c.slice(1).join(' ')) }); }); }
        return (intro || timeline.length || credits.length) ? { page, intro, timeline, credits } : null;
      } catch (e) { return null; }
    })();
    _rwxWikiDevCache.set(shipName, p);
    return p;
  }

  function rwxFetchRsiPhotos(shipUrl, shipName) {
    if (!shipUrl && !shipName) return Promise.resolve([]);
    const cacheKey = shipUrl || shipName;
    if (_rwxPhotoCache.has(cacheKey)) return _rwxPhotoCache.get(cacheKey);
    const asObj = (arr, tag) => (arr || []).map(u => (u && typeof u === 'object') ? u : { url: u, tag: tag || null });
    const p = (async () => {
      // 1) Galeria da wiki (starcitizen.tools) — a mais completa (dezenas de fotos, já com tags por seção)
      let wiki = [];
      try { wiki = await rwxFetchWikiPhotos(shipName); } catch (e) {}
      if (wiki.length >= 4) return wiki;
      // 2) Galeria oficial da RSI (GetShip -> imageComposer "media_list") -> tag "Official"
      let rsi = [];
      try { if (window.RWXHolo3D && window.RWXHolo3D.resolvePhotos) rsi = (await window.RWXHolo3D.resolvePhotos({ url: shipUrl })) || []; } catch (e) {}
      rsi = asObj(rsi, 'Official');
      if (wiki.length || rsi.length) return wiki.length > rsi.length ? wiki : rsi; // o maior conjunto
      // 3) Fallback: raspagem antiga da HTML (caso ambos falhem) -> sem tag
      try {
        const r = await fetch('https://robertsspaceindustries.com' + shipUrl);
        if (!r.ok) return [];
        const text = (await r.text()).replace(/\\\//g, '/');
        const re = /https:\/\/robertsspaceindustries\.com\/i\/[a-f0-9]+\/resize\((\d+),\d+,cover,([^)]+)\)\/source\.(?:webp|jpg|png)/gi;
        const byToken = new Map(); let m;
        while ((m = re.exec(text))) { const url = m[0], w = parseInt(m[1], 10), tok = m[2]; const c = byToken.get(tok); if (!c || w > c.w) byToken.set(tok, { url, w }); }
        return asObj([...byToken.values()].map(v => v.url), null);
      } catch (e) { return []; }
    })();
    _rwxPhotoCache.set(cacheKey, p);
    return p;
  }

  // Lightbox: imagem ampliada com zoom no scroll, pan ao arrastar, 2 cliques reseta, clique fora fecha.
  // Recebe a lista completa {url, tag} + índice inicial, exibindo os mesmos controles da galeria
  // (navegação ‹/›, tag da categoria, download, contador) também no modo ampliado. `onIndexChange`
  // sincroniza o índice de volta para a galeria ao fechar. Aceita também uma string única (compat).
  function rwxOpenPhotoLightbox(photos, startIdx, shipName, onIndexChange) {
    if (typeof photos === 'string') photos = [{ url: photos, tag: null }];
    photos = (photos || []).map(p => (p && typeof p === 'object') ? p : { url: p, tag: null });
    if (!photos.length) return;
    let i = Math.min(Math.max(startIdx || 0, 0), photos.length - 1);
    const ov = document.createElement('div');
    ov.className = 'rwx-lightbox';
    ov.style.cssText = 'position:fixed;inset:0;z-index:2147483647;background:rgba(5,12,20,.93);display:flex;align-items:center;justify-content:center;overflow:hidden;cursor:zoom-out;';
    const img = document.createElement('img');
    img.draggable = false;
    img.style.cssText = 'max-width:94vw;max-height:88vh;object-fit:contain;cursor:grab;transform-origin:center center;will-change:transform;user-select:none;-webkit-user-drag:none;box-shadow:0 10px 50px rgba(0,0,0,.6);';
    img.onerror = () => { img.src = _RWX_PH; };
    let scale = 1, tx = 0, ty = 0;
    const apply = () => { img.style.transform = `translate(${tx}px,${ty}px) scale(${scale})`; };
    // ---- barra superior: tag (esq.) + download + contador ----
    const bar = document.createElement('div');
    bar.style.cssText = 'position:fixed;top:18px;right:20px;display:flex;align-items:center;gap:8px;z-index:3;';
    const tagEl = document.createElement('span');
    tagEl.style.cssText = 'display:none;align-items:center;height:32px;box-sizing:border-box;background:rgba(64,169,255,.18);color:#8fd0ff;border:1px solid rgba(64,169,255,.5);border-radius:4px;padding:0 11px;font-size:12px;font-weight:600;font-family:Electrolize,Arial,sans-serif;white-space:nowrap;';
    const dlBtn = document.createElement('button');
    dlBtn.type = 'button'; dlBtn.title = 'Download image (best quality)'; dlBtn.setAttribute('aria-label', 'Download image');
    dlBtn.style.cssText = 'display:flex;align-items:center;justify-content:center;width:34px;height:32px;box-sizing:border-box;background:rgba(15,44,62,.92);color:#fff;border:1px solid rgba(64,169,255,.5);border-radius:4px;cursor:pointer;padding:0;line-height:0;transition:all .2s;';
    dlBtn.innerHTML = '<svg width="17" height="17" viewBox="0 0 24 24" fill="none" stroke="#40a9ff" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M21 15v4a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-4"/><polyline points="7 10 12 15 17 10"/><line x1="12" y1="15" x2="12" y2="3"/></svg>';
    dlBtn.onmouseenter = () => { dlBtn.style.background = 'rgba(64,169,255,.8)'; };
    dlBtn.onmouseleave = () => { dlBtn.style.background = 'rgba(15,44,62,.92)'; };
    const counter = document.createElement('div');
    counter.style.cssText = 'display:flex;align-items:center;height:32px;box-sizing:border-box;background:rgba(15,44,62,.92);color:#fff;padding:0 11px;border-radius:4px;font-size:13px;font-weight:bold;font-family:Electrolize,Arial,sans-serif;';
    bar.appendChild(tagEl); bar.appendChild(dlBtn); bar.appendChild(counter);
    // ---- setas de navegação ----
    const navBtn = (left) => { const b = document.createElement('button'); b.innerHTML = left ? '‹' : '›'; b.style.cssText = `position:fixed;${left ? 'left' : 'right'}:20px;top:50%;transform:translateY(-50%);background:rgba(15,44,62,.85);color:#fff;border:1px solid rgba(64,169,255,.5);border-radius:6px;font-size:40px;line-height:1;font-family:Arial,sans-serif;width:58px;height:74px;cursor:pointer;z-index:3;transition:all .2s;display:${photos.length > 1 ? 'flex' : 'none'};align-items:center;justify-content:center;padding:0;`; b.onmouseenter = () => { b.style.background = 'rgba(64,169,255,.8)'; }; b.onmouseleave = () => { b.style.background = 'rgba(15,44,62,.85)'; }; return b; };
    const prevB = navBtn(true), nextB = navBtn(false);
    const update = () => {
      scale = 1; tx = 0; ty = 0; apply();
      img.src = photos[i].url;
      counter.textContent = `${i + 1} / ${photos.length}`;
      if (photos[i].tag) { tagEl.textContent = photos[i].tag; tagEl.style.display = 'flex'; } else tagEl.style.display = 'none';
      if (onIndexChange) onIndexChange(i);
    };
    const go = (d) => { if (photos.length < 2) return; i = (i + d + photos.length) % photos.length; update(); };
    ov.addEventListener('wheel', (e) => {                 // zoom (centrado no cursor)
      e.preventDefault();
      const ns = Math.min(8, Math.max(1, scale * (e.deltaY < 0 ? 1.15 : 1 / 1.15)));
      const rect = img.getBoundingClientRect();
      const dx = e.clientX - (rect.left + rect.width / 2), dy = e.clientY - (rect.top + rect.height / 2), ratio = ns / scale;
      tx -= dx * (ratio - 1); ty -= dy * (ratio - 1); scale = ns;
      if (scale === 1) { tx = 0; ty = 0; }
      apply();
    }, { passive: false });
    let drag = false, sx = 0, sy = 0, stx = 0, sty = 0, dragMoved = false, suppress = false;
    img.addEventListener('mousedown', (e) => { e.preventDefault(); e.stopPropagation(); drag = true; dragMoved = false; sx = e.clientX; sy = e.clientY; stx = tx; sty = ty; img.style.cursor = 'grabbing'; });
    const onMove = (e) => { if (!drag) return; tx = stx + (e.clientX - sx); ty = sty + (e.clientY - sy); if (Math.abs(e.clientX - sx) + Math.abs(e.clientY - sy) > 3) dragMoved = true; apply(); };
    const onUp = () => { if (!drag) return; drag = false; img.style.cursor = 'grab'; if (dragMoved) { suppress = true; setTimeout(() => { suppress = false; }, 0); } }; // suprime só o clique que encerra o arraste
    window.addEventListener('mousemove', onMove); window.addEventListener('mouseup', onUp);
    img.addEventListener('dblclick', (e) => { e.preventDefault(); e.stopPropagation(); scale = 1; tx = 0; ty = 0; apply(); }); // 2 cliques: tamanho normal
    img.addEventListener('click', (e) => e.stopPropagation());    // clique na imagem não fecha
    dlBtn.onclick = (e) => { e.stopPropagation(); rwxDownloadImage(photos[i].url, shipName, i + 1); };
    prevB.onclick = (e) => { e.stopPropagation(); go(-1); };
    nextB.onclick = (e) => { e.stopPropagation(); go(1); };
    bar.addEventListener('click', (e) => e.stopPropagation()); // cliques na barra não fecham o lightbox
    const close = () => { window.removeEventListener('mousemove', onMove); window.removeEventListener('mouseup', onUp); document.removeEventListener('keydown', onKey, true); ov.remove(); };
    // captura + stopImmediatePropagation: o 1º Esc fecha só o lightbox, não o viewer.
    // ←/→ navegam; Enter: se com zoom, restaura ao normal; se normal, fecha.
    const onKey = (e) => {
      if (e.key === 'Escape') { e.stopImmediatePropagation(); e.preventDefault(); close(); }
      else if (e.key === 'ArrowLeft') { e.stopImmediatePropagation(); e.preventDefault(); go(-1); }
      else if (e.key === 'ArrowRight') { e.stopImmediatePropagation(); e.preventDefault(); go(1); }
      else if (e.key === 'Enter') { e.stopImmediatePropagation(); e.preventDefault(); if (scale > 1) { scale = 1; tx = 0; ty = 0; apply(); } else close(); }
    };
    document.addEventListener('keydown', onKey, true);
    ov.addEventListener('click', () => { if (suppress) return; close(); }); // clique fora fecha (ignora o clique que encerra o arraste)
    ov.appendChild(img); ov.appendChild(bar); ov.appendChild(prevB); ov.appendChild(nextB); document.body.appendChild(ov);
    update();
  }

  // Monta a galeria dentro de `container`: usa os `fallbackPhotos` de imediato e, quando a RSI
  // responder, troca pelas fotos da página oficial. onCount atualiza o rótulo da aba Photos.
  const _RWX_PH = 'data:image/svg+xml,%3Csvg xmlns=%22http://www.w3.org/2000/svg%22 width=%22800%22 height=%22400%22%3E%3Crect fill=%22%23102030%22 width=%22800%22 height=%22400%22/%3E%3Ctext x=%2250%25%22 y=%2250%25%22 dominant-baseline=%22middle%22 text-anchor=%22middle%22 fill=%22%2340a9ff%22 font-size=%2218%22%3EImage unavailable%3C/text%3E%3C/svg%3E';
  // valida uma URL de imagem (carrega de fato); descarta as quebradas antes de montar a galeria
  const _rwxValidImg = (url) => new Promise(res => { const i = new Image(); i.onload = () => res(i.naturalWidth > 1); i.onerror = () => res(false); i.src = url; });
  // baixa a imagem atual na melhor resolução disponível. As fotos da RSI são same-origin
  // (robertsspaceindustries.com/i/...), então fetch->blob funciona direto; em imagens de outro
  // domínio (fallback transitório) cai para abrir em nova aba p/ o usuário salvar manualmente.
  async function rwxDownloadImage(url, shipName, n) {
    if (!url || url.startsWith('data:')) return;
    const safe = (shipName || 'ship').replace(/[^\w.\- ]+/g, '').trim() || 'ship';
    const ext = ((url.match(/\.(webp|jpe?g|png|gif)(?:[?#]|$)/i) || [])[1] || 'webp').toLowerCase();
    const fname = `${safe} ${n}.${ext}`;
    try {
      const r = await fetch(url);
      if (!r.ok) throw new Error('HTTP ' + r.status);
      const blob = await r.blob();
      const obj = URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = obj; a.download = fname;
      document.body.appendChild(a); a.click(); a.remove();
      setTimeout(() => URL.revokeObjectURL(obj), 4000);
    } catch (e) {
      console.warn('Download direto falhou (provável cross-origin), abrindo em nova aba:', e);
      window.open(url, '_blank', 'noopener');
    }
  }
  // deriva os tokens de variante para distinguir naves da mesma linha (base + variantes com 2º nome).
  // "irmãs" = naves com a MESMA 1ª palavra e nome diferente (ex.: Sabre / Sabre Raven / Sabre Raven EX).
  // requireTokens: tokens curtos próprios (2 letras, ex.: "ex"/"rn"/"qi") que o vídeo DEVE conter.
  // excludeTokens: tokens das OUTRAS variantes que não podem estar no TÍTULO do vídeo.
  function rwxVariantTokens(name) {
    const COMMON = new Set(['mk', 'i', 'ii', 'iii', 'iv', 'v', 'vi', 'vii', 'viii', 'ix', 'x', 'the', 'and', 'for', 'of', 'a', 'an']);
    const toks = (s) => (s || '').toLowerCase().split(/[^a-z0-9]+/).filter(Boolean);
    const my = toks(name); const mySet = new Set(my); const base = my[0] || '';
    const sibs = (allShips || []).map(s => s && s.name).filter(n => n && toks(n)[0] === base && n.toLowerCase() !== name.toLowerCase());
    if (!sibs.length) return { requireTokens: [], excludeTokens: [] };     // sem irmãs -> sem filtro
    const excl = new Set();
    sibs.forEach(n => toks(n).forEach(t => { if (!mySet.has(t) && !COMMON.has(t) && t.length >= 2) excl.add(t); }));
    // exige só os tokens curtos (2 letras, sem dígito) do próprio nome: distinguem variantes como "EX"/"RN"
    const require = my.filter(t => t.length === 2 && !COMMON.has(t) && !/\d/.test(t));
    return { requireTokens: require, excludeTokens: [...excl] };
  }
  // pede ao content.js/background o 1º vídeo do canal oficial da CIG para o nome da nave.
  // galeria de vídeos do canal da CIG (lista de {id, title})
  function rwxFetchYtVideos(query) {
    const variant = rwxVariantTokens(query);
    return new Promise((resolve) => {
      const reqId = 'ytv_' + Date.now() + '_' + Math.random().toString(36).slice(2, 7);
      const to = setTimeout(() => { window.removeEventListener('message', h); resolve([]); }, 15000);
      function h(ev) {
        if (ev.source !== window) return;
        const d = ev.data;
        if (!d || d.type !== 'YT_VIDEOS_RESPONSE' || d.reqId !== reqId) return;
        clearTimeout(to); window.removeEventListener('message', h);
        resolve((d.success && Array.isArray(d.videos)) ? d.videos : []);
      }
      window.addEventListener('message', h);
      window.postMessage({ type: 'FETCH_YT_VIDEOS', query: query, reqId: reqId, requireTokens: variant.requireTokens, excludeTokens: variant.excludeTokens }, '*');
    });
  }
  // data de publicação de um vídeo (sob demanda)
  function rwxFetchYtDate(videoId) {
    return new Promise((resolve) => {
      const reqId = 'ytd_' + Date.now() + '_' + Math.random().toString(36).slice(2, 7);
      const to = setTimeout(() => { window.removeEventListener('message', h); resolve(null); }, 10000);
      function h(ev) {
        if (ev.source !== window) return;
        const d = ev.data;
        if (!d || d.type !== 'YT_DATE_RESPONSE' || d.reqId !== reqId) return;
        clearTimeout(to); window.removeEventListener('message', h);
        resolve(d.publishDate || null);
      }
      window.addEventListener('message', h);
      window.postMessage({ type: 'FETCH_YT_DATE', videoId: videoId, reqId: reqId }, '*');
    });
  }

  // segurar e arrastar para rolar horizontalmente uma tira (thumbs de foto/vídeo). Diferencia clique
  // de arraste por limiar e cancela o clique quando houve arraste (não dispara o clique da thumb).
  function rwxEnableDragScroll(el) {
    let down = false, startX = 0, startScroll = 0, dragged = false;
    el.addEventListener('mousedown', (e) => {
      if (e.button !== 0) return;
      if (el.scrollWidth <= el.clientWidth) return;        // nada a rolar na horizontal
      e.preventDefault();
      down = true; dragged = false; startX = e.pageX; startScroll = el.scrollLeft;
    });
    el.addEventListener('mousemove', (e) => {
      if (!down) return;
      const dx = e.pageX - startX;
      if (!dragged && Math.abs(dx) > 4) { dragged = true; el.style.cursor = 'grabbing'; }
      if (dragged) { el.scrollLeft = startScroll - dx; e.preventDefault(); }
    });
    const end = () => { down = false; el.style.cursor = ''; };
    el.addEventListener('mouseup', end);
    el.addEventListener('mouseleave', end);
    el.addEventListener('click', (e) => { if (dragged) { e.stopPropagation(); e.preventDefault(); dragged = false; } }, true); // arraste cancela o clique
  }

  function rwxBuildPhotoGallery(container, fallbackPhotos, shipUrl, onCount, shipName) {
    // normaliza para objetos {url, tag}: fontes UEX/fallback vêm como strings; wiki/RSI já vêm com tag
    const norm = (p) => (p && typeof p === 'object') ? p : { url: p, tag: null };
    let photos = (Array.isArray(fallbackPhotos) && fallbackPhotos.length) ? fallbackPhotos.map(norm) : [];
    let idx = 0, mainEl = null, counterEl = null, thumbsEl = null, tagEl = null;
    const msg = (t) => { container.innerHTML = `<div style="padding:30px;text-align:center;color:#6b8da6;font-size:12px;font-family:Electrolize,Arial,sans-serif;">${t}</div>`; };
    const updateThumbs = () => { if (!thumbsEl) return;[...thumbsEl.children].forEach((t, i) => t.style.border = i === idx ? '2px solid #40a9ff' : '2px solid rgba(64,169,255,.2)'); if (thumbsEl.children[idx]) thumbsEl.children[idx].scrollIntoView({ behavior: 'smooth', block: 'nearest', inline: 'center' }); };
    const setTag = () => { if (!tagEl) return; const t = photos[idx] && photos[idx].tag; if (t) { tagEl.textContent = t; tagEl.style.display = 'inline-block'; } else tagEl.style.display = 'none'; };
    const show = () => { if (!mainEl) return; mainEl.style.opacity = '0'; setTimeout(() => { mainEl.src = photos[idx].url; mainEl.style.opacity = '1'; if (counterEl) counterEl.textContent = `${idx + 1} / ${photos.length}`; setTag(); updateThumbs(); }, 150); };
    const go = (dir) => { if (photos.length < 2) return; idx = (idx + dir + photos.length) % photos.length; show(); }; // navega (setas do teclado e botões) com auto-scroll das thumbs
    const open = () => { if (photos.length) rwxOpenPhotoLightbox(photos, idx, shipName, (i) => { idx = i; show(); }); }; // Enter/clique -> amplia (lightbox sincroniza o índice de volta)
    const nav = { go, open };
    function render() {
      container.innerHTML = ''; mainEl = counterEl = thumbsEl = null;
      if (!photos.length) { msg('No photos available.'); return; }
      if (idx >= photos.length) idx = 0;
      const wrap = document.createElement('div');
      wrap.style.cssText = 'position:relative;width:100%;height:400px;overflow:hidden;border-radius:4px;border:1px solid rgba(64,169,255,.2);background:#0a1e2e;';
      mainEl = document.createElement('img');
      mainEl.src = photos[idx].url; mainEl.title = 'Click to zoom';
      mainEl.style.cssText = 'width:100%;height:100%;object-fit:contain;display:block;transition:opacity .3s;cursor:zoom-in;';
      mainEl.onerror = () => { mainEl.src = _RWX_PH; };
      mainEl.onclick = () => open();
      // barra superior direita: botão de download (à esquerda) + contador de imagens
      const topBar = document.createElement('div');
      topBar.style.cssText = 'position:absolute;top:10px;right:10px;display:flex;align-items:center;gap:8px;z-index:3;';
      const dlBtn = document.createElement('button');
      dlBtn.type = 'button'; dlBtn.title = 'Download image (best quality)'; dlBtn.setAttribute('aria-label', 'Download image');
      dlBtn.style.cssText = 'display:flex;align-items:center;justify-content:center;width:30px;height:28px;background:rgba(15,44,62,.9);color:#fff;border:1px solid rgba(64,169,255,.5);border-radius:4px;cursor:pointer;padding:0;line-height:0;transition:all .2s;';
      dlBtn.innerHTML = '<svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="#40a9ff" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M21 15v4a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-4"/><polyline points="7 10 12 15 17 10"/><line x1="12" y1="15" x2="12" y2="3"/></svg>';
      dlBtn.onmouseenter = () => { dlBtn.style.background = 'rgba(64,169,255,.8)'; dlBtn.style.borderColor = '#40a9ff'; };
      dlBtn.onmouseleave = () => { dlBtn.style.background = 'rgba(15,44,62,.9)'; dlBtn.style.borderColor = 'rgba(64,169,255,.5)'; };
      dlBtn.onclick = (e) => { e.stopPropagation(); rwxDownloadImage(photos[idx].url, shipName, idx + 1); };
      counterEl = document.createElement('div');
      counterEl.style.cssText = 'background:rgba(15,44,62,.9);color:#fff;padding:5px 10px;border-radius:4px;font-size:12px;font-weight:bold;';
      counterEl.textContent = `${idx + 1} / ${photos.length}`;
      // tag da categoria (Official/In-game/Whitebox/Concepts…) à esquerda do botão de download
      tagEl = document.createElement('span');
      tagEl.style.cssText = 'display:none;background:rgba(64,169,255,.18);color:#8fd0ff;border:1px solid rgba(64,169,255,.5);border-radius:4px;padding:4px 9px;font-size:11px;font-weight:600;font-family:Electrolize,Arial,sans-serif;white-space:nowrap;';
      topBar.appendChild(tagEl); topBar.appendChild(dlBtn); topBar.appendChild(counterEl);
      setTag();
      const navBtn = (left) => { const b = document.createElement('button'); b.innerHTML = left ? '‹' : '›'; b.style.cssText = `position:absolute;${left ? 'left' : 'right'}:10px;top:50%;transform:translateY(-50%);background:rgba(15,44,62,.9);color:#fff;border:1px solid rgba(64,169,255,.5);border-radius:4px;font-size:32px;width:50px;height:50px;cursor:pointer;z-index:2;transition:all .3s;display:${photos.length > 1 ? 'block' : 'none'};`; b.onmouseenter = () => { b.style.background = 'rgba(64,169,255,.8)'; b.style.borderColor = '#40a9ff'; }; b.onmouseleave = () => { b.style.background = 'rgba(15,44,62,.9)'; b.style.borderColor = 'rgba(64,169,255,.5)'; }; return b; };
      const prev = navBtn(true), next = navBtn(false);
      prev.onclick = (e) => { e.stopPropagation(); go(-1); };
      next.onclick = (e) => { e.stopPropagation(); go(1); };
      wrap.appendChild(mainEl); wrap.appendChild(topBar); wrap.appendChild(prev); wrap.appendChild(next);
      container.appendChild(wrap);
      if (photos.length > 1) {
        thumbsEl = document.createElement('div');
        // padding lateral: a 1ª/última thumb cresce (scale/borda ao ficar selecionada) e sem folga
        // a borda esquerda era cortada pelo overflow-x. scroll-padding centraliza melhor no scrollIntoView.
        thumbsEl.style.cssText = 'display:flex;gap:8px;margin-top:10px;overflow-x:auto;padding:6px 8px;scroll-padding-inline:8px;';
        photos.forEach((ph, i) => {
          const t = document.createElement('img'); t.src = ph.url;
          t.style.cssText = `width:80px;height:60px;object-fit:cover;border-radius:4px;cursor:pointer;border:2px solid ${i === idx ? '#40a9ff' : 'rgba(64,169,255,.2)'};transition:all .3s;flex-shrink:0;`;
          t.onerror = () => { t.src = _RWX_PH; };
          t.onclick = () => { idx = i; show(); };
          t.onmouseenter = () => { if (i !== idx) { t.style.borderColor = '#40a9ff'; t.style.transform = 'scale(1.05)'; } };
          t.onmouseleave = () => { if (i !== idx) { t.style.borderColor = 'rgba(64,169,255,.2)'; t.style.transform = 'scale(1)'; } };
          thumbsEl.appendChild(t);
        });
        thumbsEl.style.cursor = 'grab';
        rwxEnableDragScroll(thumbsEl); // segurar e arrastar rola as thumbs na horizontal
        container.appendChild(thumbsEl);
      }
    }
    // setas do teclado navegam quando o mouse está sobre esta galeria (e sem lightbox aberto)
    container.addEventListener('mouseenter', () => { _rwxActiveGallery = nav; });
    container.addEventListener('mouseleave', () => { if (_rwxActiveGallery === nav) _rwxActiveGallery = null; });
    if (photos.length) render(); else msg('Loading photos…');
    rwxFetchRsiPhotos(shipUrl, shipName).then((list) => {
      // URLs vêm de APIs (wiki/RSI) e são confiáveis; imagens quebradas (raras) caem no placeholder via onerror
      if (list && list.length) { photos = list; idx = 0; render(); if (onCount) onCount(photos.length); return; }
      if (!photos.length) msg('No photos available.');
    });
  }
  // navegação por teclado da galeria ativa (a que está sob o mouse); ignora se um lightbox está aberto
  let _rwxActiveGallery = null;
  document.addEventListener('keydown', (e) => {
    if (!_rwxActiveGallery || document.querySelector('.rwx-lightbox')) return;
    if (e.key === 'ArrowLeft') { e.preventDefault(); _rwxActiveGallery.go(-1); }
    else if (e.key === 'ArrowRight') { e.preventDefault(); _rwxActiveGallery.go(1); }
    else if (e.key === 'Enter') { e.preventDefault(); _rwxActiveGallery.open(); } // Enter amplia a imagem atual
  });

  const btn = document.getElementById('rwx-ship-viewer-button');
  if (btn) {
    btn.onclick = () => {
      console.log('Button clicked, action:', buttonAction);

      // Verificar se está no site RSI
      const isRSISite = window.location.hostname.includes('robertsspaceindustries.com');

      if (buttonAction === 'upgrades') {
        // o menu "All Products" só existe nas páginas de loja (pledge/store)
        const hasStoreMenu = /\/(pledge|store)(\/|$|\?)/.test(window.location.pathname);
        if (isRSISite && hasStoreMenu) {
          openRSIUpgrades();
        } else {
          // sem o menu na página atual: vai para o carrinho e abre o Upgrades no boot
          goToCartThenUpgrades();
        }
        return;
      }

      if (isRSISite) {
        // Está no site RSI, toggle viewer
        console.log('Toggling viewer on RSI site');
        window.RWXShipViewer.toggle();
      } else {
        // Não está no site RSI, abre em nova aba
        console.log('Not on RSI site, opening in new tab');
        window.open('https://robertsspaceindustries.com?rwx_open_viewer=true', '_blank');
      }
    };
    console.log('Button event listener added');
  }

  /* ================= BUSCAR PREÇOS DA UEX API ================= */

  async function fetchPricesUEX() {
    try {
      if (!uexAPI) {
        console.warn('⚠️ UEX API não disponível para buscar preços');
        return null;
      }

      console.log('💰 Buscando preços da UEX API...');
      
      // Buscar preços da API UEX
      await uexAPI.getPrices();
      
      if (!uexAPI.pricesMap || uexAPI.pricesMap.size === 0) {
        console.warn('⚠️ Nenhum preço encontrado na UEX API');
        return null;
      }

      // Converter para o formato esperado pelo código existente
      const pricesMap = {};
      
      allShips.forEach(ship => {
        const priceData = uexAPI.getPriceByName(ship.name);
        
        if (priceData) {
          pricesMap[ship.name] = {
            msrp: priceData.msrp ? priceData.msrp * 100 : null, // Converter $ para cents
            warbond: priceData.warbond ? priceData.warbond * 100 : null,
            standard: null, // Não temos mais "Standard", só MSRP
            // flag da UEX indicando Warbond em venda no momento
            warbondAvailable: priceData.on_sale_warbond === 1
          };
        }
      });

      console.log('✅ Preços UEX carregados:', Object.keys(pricesMap).length, 'naves com preço');
      return pricesMap;
      
    } catch (e) {
      console.error('❌ Erro ao buscar preços UEX:', e);
      return null;
    }
  }

/* ================= BUSCAR PREÇOS OFICIAIS DA RSI (GraphQL v2) ================= */

  // Localiza o token CSRF exposto pela página do RSI
  function findCsrfToken() {
    const meta = document.querySelector('meta[name="csrf-token"]');
    if (meta?.content) return meta.content;
    if (window.__CSRF_TOKEN__) return window.__CSRF_TOKEN__;
    const m = document.cookie.match(/(?:^|;\s*)[^=]*(?:csrf|xsrf)[^=]*=([^;]+)/i);
    return m ? decodeURIComponent(m[1]) : null;
  }

  // Normaliza nomes para casar Ship Matrix x Pledge Store
  function normalizeShipName(name) {
    return (name || '').toLowerCase().replace(/[^a-z0-9]+/g, ' ').trim();
  }

  // Casa o nome da Ship Matrix com o índice da Pledge Store
  function matchRSIShip(name, rsiIndex) {
    const norm = normalizeShipName(name);
    if (rsiIndex.has(norm)) return rsiIndex.get(norm);
    // match parcial (ex.: variações de prefixo/sufixo entre as duas fontes)
    for (const [key, value] of rsiIndex.entries()) {
      if (key.includes(norm) || norm.includes(key)) return value;
    }
    return null;
  }

  async function fetchPricesRSI(forceRefresh = false) {
    try {
      // tenta cache primeiro (formato: { ships, offered }); ignora cache se for atualização forçada
      let data = forceRefresh ? null : getCache(CACHE_RSI_PRICES_KEY, CACHE_DURATION_1H);
      // descarta cache em formato antigo ou sem ofertas válidas (força novo fetch)
      if (data && (Array.isArray(data) || !Array.isArray(data.offered) || data.offered.length === 0)) {
        data = null;
      }

      if (!data) {
        console.log('💰 Buscando preços oficiais da RSI (GraphQL v2)...');

        const rsiHeaders = {
          'Content-Type': 'application/json',
          'x-csrf-token': findCsrfToken() || '',
          'accept-language': 'en'
        };

        // 1ª request: catálogo completo (isolada, como o widget faz)
        const resInit = await fetch(API_GRAPHQL, {
          method: 'POST',
          credentials: 'include',
          headers: rsiHeaders,
          body: JSON.stringify([{
            operationName: 'initShipUpgrade',
            variables: {},
            query: `query initShipUpgrade { ships { id name msrp
              skus { id title price available availableStock unlimitedStock } } }`
          }])
        });

        if (!resInit.ok) {
          console.warn('⚠️ RSI GraphQL v2 indisponível:', resInit.status);
          return null;
        }

        const jsonInit = await resInit.json();
        const ships = jsonInit?.[0]?.data?.ships;

        if (!Array.isArray(ships) || ships.length === 0) {
          console.warn('⚠️ Formato inesperado (initShipUpgrade):', JSON.stringify(jsonInit).slice(0, 300));
          return null;
        }

        // 2ª request: ofertas ativas do painel "To:" (separada, como o widget faz)
        let offered = [];
        try {
          // inicializa o contexto de conta da store (o resolver "to" exige; expira rápido)
          await fetch('/api/account/v2/setAuthToken',
            { method: 'POST', credentials: 'include', headers: rsiHeaders });
          await fetch('/api/ship-upgrades/setContextToken',
            { method: 'POST', credentials: 'include', headers: rsiHeaders, body: '{}' });

          const resFilter = await fetch(API_GRAPHQL, {
            method: 'POST',
            credentials: 'include',
            headers: rsiHeaders,
            body: JSON.stringify([{
              operationName: 'filterShips',
              variables: { fromFilters: [], toFilters: [] },
              // query idêntica à do widget (o endpoint rejeita variações)
              query: "query filterShips($fromId: Int, $toId: Int, $fromFilters: [FilterConstraintValues], $toFilters: [FilterConstraintValues]) {\n  from(to: $toId, filters: $fromFilters) {\n    ships {\n      id\n    }\n  }\n  to(from: $fromId, filters: $toFilters) {\n    featured {\n      reason\n      style\n      tagLabel\n      tagStyle\n      footNotes\n      shipId\n    }\n    ships {\n      id\n      skus {\n        id\n        price\n        upgradePrice\n        unlimitedStock\n        showStock\n        available\n        availableStock\n      }\n    }\n  }\n}\n"
            }])
          });
          const jsonFilter = await resFilter.json();
          offered = jsonFilter?.[0]?.data?.to?.ships || [];
          if (!offered.length) {
            console.warn('⚠️ filterShips sem ofertas. Resposta:',
              JSON.stringify(jsonFilter?.[0]?.errors || jsonFilter).slice(0, 300));
          }
        } catch (err) {
          console.warn('⚠️ filterShips falhou (destaque Warbond indisponível):', err.message);
        }

        data = { ships, offered };
        // só grava cache com ofertas válidas, para não congelar estado errado por 1h
        if (offered.length) setCache(CACHE_RSI_PRICES_KEY, data);
      }

      // índice do catálogo por nome normalizado
      const rsiIndex = new Map();
      data.ships.forEach(s => rsiIndex.set(normalizeShipName(s.name), s));

      // mapa shipId -> conjunto de preços atualmente ofertados no painel "To:"
      const offeredPrices = new Map();
      data.offered.forEach(s => {
        offeredPrices.set(s.id, new Set((s.skus || []).map(k => k.price)));
      });

      // converte para o formato do renderer, chaveado pelo nome da Ship Matrix
      const pricesMap = {};
      allShips.forEach(ship => {
        const rsiShip = matchRSIShip(ship.name, rsiIndex);
        if (!rsiShip) return;

        // preços já vêm em centavos, mesmo formato do renderer
        const skuPrice = title => rsiShip.skus?.find(k => k.title === title)?.price || null;
        const warbondSku = rsiShip.skus?.find(k => k.title === 'Warbond Edition');

        // Warbond disponível = painel "To:" oferta um SKU com o preço do Warbond do catálogo
        const warbondAvailable = !!(warbondSku &&
          offeredPrices.get(rsiShip.id)?.has(warbondSku.price));

        pricesMap[ship.name] = {
          msrp: rsiShip.msrp || skuPrice('Standard Edition') || null,
          standard: skuPrice('Standard Edition'),
          warbond: warbondSku?.price || null,
          warbondAvailable: warbondAvailable
        };
      });

      const count = Object.keys(pricesMap).length;
      console.log('✅ Preços oficiais RSI carregados:', count, 'naves com preço');
      return count > 0 ? pricesMap : null;

    } catch (e) {
      console.warn('⚠️ Erro ao buscar preços RSI:', e.message);
      return null;
    }
  }

  /* ================= BUSCAR PREÇOS aUEC DA UEX API ================= */

  async function fetchAUECPricesUEX() {
    try {
      if (!uexAPI) {
        console.warn('⚠️ UEX API not available for aUEC prices');
        return null;
      }

      console.log('💰 Fetching aUEC prices from UEX API...');
      
      // Buscar preços aUEC da API UEX
      await uexAPI.getAUECPrices();
      
      if (!uexAPI.auecPricesMap || uexAPI.auecPricesMap.size === 0) {
        console.warn('⚠️ No aUEC prices found in UEX API');
        return null;
      }

      // Converter para o formato esperado pelo código existente
      const auecPricesMap = {};
      
      allShips.forEach(ship => {
        const priceData = uexAPI.getAUECPriceByName(ship.name);
        
        if (priceData && priceData.price) {
          auecPricesMap[ship.name] = priceData.price;
        }
      });

      console.log('✅ aUEC prices loaded:', Object.keys(auecPricesMap).length, 'ships with aUEC price');
      return auecPricesMap;
      
    } catch (e) {
      console.error('❌ Error fetching aUEC prices:', e);
      return null;
    }
  }

  /* ================= RENDER ================= */

  let allShips = [];
  let pricesData = null;
  let auecPricesData = null;
  let currentSort = { column: 'name', ascending: true };
  let showOnlyFavorites = false;
  let showOnlyWarbond = false; // filtro: somente naves com Warbond disponível

  // Configurações persistentes
  const SETTINGS_KEY = 'rwx_viewer_settings';

  function saveSettings() {
    try {
      const settings = {
        searchText: document.getElementById('search-input')?.value || '',
        manufacturerFilter: document.getElementById('filter-manufacturer')?.value || '',
        typeFilter: document.getElementById('filter-type')?.value || '',
        statusFilter: document.getElementById('filter-status')?.value || '',
        currencyFilter: document.getElementById('filter-currency')?.value || 'USD',
        showOnlyFavorites: showOnlyFavorites,
        showOnlyWarbond: showOnlyWarbond,
        currentSort: currentSort,
        timestamp: Date.now()
      };
      localStorage.setItem(SETTINGS_KEY, JSON.stringify(settings));
    } catch (e) {
      console.warn('Error saving settings:', e);
    }
  }

  function loadSettings() {
    try {
      const saved = localStorage.getItem(SETTINGS_KEY);
      if (saved) {
        return JSON.parse(saved);
      }
    } catch (e) {
      console.warn('Error loading settings:', e);
    }
    return null;
  }

  let favoriteShips = new Set();

  // Carregar favoritos do localStorage
  try {
    const saved = localStorage.getItem('rwx_favorite_ships');
    if (saved) {
      favoriteShips = new Set(JSON.parse(saved));
    }
  } catch (e) {
    console.warn('Error loading favorites:', e);
  }

  function saveFavorites() {
    try {
      localStorage.setItem('rwx_favorite_ships', JSON.stringify([...favoriteShips]));
    } catch (e) {
      console.warn('Error saving favorites:', e);
    }
  }

  function toggleFavorite(shipName) {
    if (favoriteShips.has(shipName)) {
      favoriteShips.delete(shipName);
    } else {
      favoriteShips.add(shipName);
    }
    saveFavorites();
  }

  function sortShips(ships, column, ascending) {
    // maior tamanho de componente (p/ colunas Weapons/Shields Size)
    const mxSize = (items) => { if (!Array.isArray(items)) return 0; let m = 0; items.forEach(c => { const s = parseInt(c && (c.size || c.component_size), 10); if (s > m) m = s; }); return m; };
    const sorted = [...ships].sort((a, b) => {
      let aVal, bVal;

      switch (column) {
        case 'name':
          aVal = a.name || '';
          bVal = b.name || '';
          break;
        case 'manufacturer':
          aVal = a.manufacturer?.name || '';
          bVal = b.manufacturer?.name || '';
          break;
        case 'type':
          aVal = a.type || '';
          bVal = b.type || '';
          break;
        case 'status':
          aVal = a.production_status || '';
          bVal = b.production_status || '';
          break;
        case 'cargo':
          aVal = a.cargocapacity || 0;
          bVal = b.cargocapacity || 0;
          break;
        case 'crew':
          aVal = a.max_crew || 0;
          bVal = b.max_crew || 0;
          break;
        case 'auec':
          // Validar preços antes de ordenar
          const validateAUEC = (ship) => {
            const auec = auecPricesData?.[ship.name];
            const msrp = pricesData?.[ship.name]?.msrp;
            if (!auec) return 0;
            if (msrp && (msrp / 100 * 1000 > auec)) return 0;
            return auec;
          };
          aVal = validateAUEC(a);
          bVal = validateAUEC(b);
          break;
        case 'msrp':
          aVal = pricesData?.[a.name]?.msrp || 0;
          bVal = pricesData?.[b.name]?.msrp || 0;
          break;
        case 'warbond':
          aVal = pricesData?.[a.name]?.warbond || 0;
          bVal = pricesData?.[b.name]?.warbond || 0;
          break;
        case 'savings':
          const aMsrp = pricesData?.[a.name]?.msrp || 0;
          const aWar = pricesData?.[a.name]?.warbond || 0;
          const bMsrp = pricesData?.[b.name]?.msrp || 0;
          const bWar = pricesData?.[b.name]?.warbond || 0;
          aVal = (aMsrp && aWar && aMsrp > aWar) ? aMsrp - aWar : 0;
          bVal = (bMsrp && bWar && bMsrp > bWar) ? bMsrp - bWar : 0;
          break;
        // --- colunas extras configuráveis ---
        case 'size': aVal = a.size || ''; bVal = b.size || ''; break;
        case 'length': aVal = a.length || 0; bVal = b.length || 0; break;
        case 'beam': aVal = a.beam || 0; bVal = b.beam || 0; break;
        case 'height': aVal = a.height || 0; bVal = b.height || 0; break;
        case 'mass': aVal = a.mass || 0; bVal = b.mass || 0; break;
        case 'scm': aVal = a.scm_speed || 0; bVal = b.scm_speed || 0; break;
        case 'boost': aVal = a.afterburner_speed || 0; bVal = b.afterburner_speed || 0; break;
        case 'pitch': aVal = a.pitch_max || 0; bVal = b.pitch_max || 0; break;
        case 'yaw': aVal = a.yaw_max || 0; bVal = b.yaw_max || 0; break;
        case 'roll': aVal = a.roll_max || 0; bVal = b.roll_max || 0; break;
        case 'hull_hp': aVal = a.hull_hp || 0; bVal = b.hull_hp || 0; break;
        case 'shield_hp': aVal = a.shield_hp || 0; bVal = b.shield_hp || 0; break;
        case 'qfuel': aVal = a.quantum_fuel_tanks || 0; bVal = b.quantum_fuel_tanks || 0; break;
        case 'hfuel': aVal = a.hydrogen_fuel_tanks || 0; bVal = b.hydrogen_fuel_tanks || 0; break;
        case 'wsize': aVal = mxSize(a.compiled?.RSIWeapon?.weapons); bVal = mxSize(b.compiled?.RSIWeapon?.weapons); break;
        default:
          return 0;
      }

      if (typeof aVal === 'string') {
        return ascending ? aVal.localeCompare(bVal) : bVal.localeCompare(aVal);
      } else {
        return ascending ? aVal - bVal : bVal - aVal;
      }
    });

    return sorted;
  }

  function getUniqueValues(ships, field) {
    const values = new Set();
    ships.forEach(ship => {
      let value;
      if (field === 'manufacturer') {
        value = ship.manufacturer?.name;
      } else if (field === 'type') {
        value = ship.type;
      } else if (field === 'status') {
        value = ship.production_status;
      }
      if (value) values.add(value);
    });
    return Array.from(values).sort();
  }

  function capitalizeFirstLetter(str) {
    if (!str) return str;
    return str.charAt(0).toUpperCase() + str.slice(1).toLowerCase();
  }

  function formatStatus(status) {
    if (!status) return '-';
    return status.split('-').map(word =>
      word.charAt(0).toUpperCase() + word.slice(1)
    ).join(' ');
  }

  function convertSizeToNumber(size) {
    if (!size || size === '-') return size;
    
    const sizeMap = {
      'S': '1',
      'I': '1',
      'M': '2',
      'II': '2',
      'L': '3',
      'III': '3',
      'XL': '4',
      'IV': '4',
      'XXL': '5',
      'V': '5'
    };
    
    const upperSize = size.toString().trim().toUpperCase();
    return sizeMap[upperSize] || size;
  }

  function renderShips(ships) {
    content.innerHTML = '';

    if (ships.length === 0) {
      content.innerHTML = '<p style="text-align:center; color:#888; margin-top:50px;">No ship found.</p>';
      return;
    }

    const statsContainer = document.createElement('div');
    Object.assign(statsContainer.style, {
      display: 'flex',
      flexShrink: '0',
      justifyContent: 'space-between',
      alignItems: 'center',
      marginBottom: '15px',
      gap: '5px'
    });

    const stats = document.createElement('div');
    stats.innerHTML = `<p style="color:#88c0d0; margin:0; font-weight:500;"><b style="color:#40a9ff;">${ships.length}</b> ships found</p>`;

    const filters = document.createElement('div');
    Object.assign(filters.style, {
      display: 'flex',
      gap: '10px',
      alignItems: 'center'
    });

    // (o botão de favoritos foi movido para o cabeçalho da coluna ★ da tabela — ver buildHeaderHTML/updateFavToggle)

    const searchInput = document.createElement('input');
    searchInput.type = 'text';
    searchInput.placeholder = 'Search for ship, manufacturer, or type...';
    searchInput.id = 'search-input';
    Object.assign(searchInput.style, {
      padding: '0 10px',
      height: '30px',
      boxSizing: 'border-box',
      background: 'rgba(16, 32, 48, 0.6)',
      color: '#e0f3ff',
      border: '1px solid rgba(64, 169, 255, 0.3)',
      borderRadius: '4px',
      fontSize: '12px',
      outline: 'none',
      width: '170px',
      transition: 'all 0.3s'
    });

    searchInput.onfocus = () => {
      searchInput.style.borderColor = '#40a9ff';
      searchInput.style.boxShadow = '0 0 8px rgba(64, 169, 255, 0.4)';
    };
    searchInput.onblur = () => {
      searchInput.style.borderColor = 'rgba(64, 169, 255, 0.3)';
      searchInput.style.boxShadow = 'none';
    };

    // desativa o histórico/autocomplete NATIVO do navegador (dropdown fora do estilo do projeto)
    searchInput.setAttribute('autocomplete', 'off');
    searchInput.setAttribute('autocorrect', 'off');
    searchInput.setAttribute('autocapitalize', 'off');
    searchInput.spellcheck = false;

    // histórico custom de buscas (estilo do projeto), salvo no localStorage
    const searchWrap = document.createElement('div');
    searchWrap.style.cssText = 'position:relative;display:inline-block;';
    searchWrap.appendChild(searchInput);
    const histBox = document.createElement('div');
    histBox.style.cssText = 'position:absolute;top:calc(100% + 4px);left:0;right:0;z-index:2147483647;display:none;background:#0d2033;border:1px solid rgba(64,169,255,0.4);border-radius:6px;padding:4px;box-shadow:0 8px 24px rgba(0,0,0,0.5);max-height:260px;overflow-y:auto;';
    searchWrap.appendChild(histBox);
    const HIST_KEY = 'rwx_search_history_v1';
    const getHist = () => { try { return JSON.parse(localStorage.getItem(HIST_KEY) || '[]'); } catch (e) { return []; } };
    const setHist = (a) => { try { localStorage.setItem(HIST_KEY, JSON.stringify(a.slice(0, 8))); } catch (e) {} };
    const addHist = (v) => { v = (v || '').trim(); if (!v) return; const a = getHist().filter(x => x.toLowerCase() !== v.toLowerCase()); a.unshift(v); setHist(a); };
    const delHist = (v) => setHist(getHist().filter(x => x !== v));
    // listas flutuantes (histórico + selects dos filtros) que devem fechar ao rolar a tabela
    const rwxCloseFloaters = [];
    let histSuppressed = false; // após rolar a tabela, o histórico só reabre ao digitar ou usar as setas
    let histItems = [];   // valores atualmente listados (para navegação por teclado)
    let histRows = [];    // elementos <div> das linhas (para destacar)
    let histSel = -1;     // índice selecionado via setas (-1 = nenhum)
    const hideHist = () => { histBox.style.display = 'none'; histSel = -1; };
    const applyHistHighlight = () => {
      histRows.forEach((r, i) => { r.style.background = (i === histSel) ? 'rgba(64,169,255,0.22)' : 'transparent'; });
      if (histSel >= 0 && histRows[histSel]) histRows[histSel].scrollIntoView({ block: 'nearest' });
    };
    const commitHist = (v) => { searchInput.value = v; addHist(v); applyFilters(); saveSettings(); hideHist(); };
    const renderHist = () => {
      const q = searchInput.value.trim().toLowerCase();
      let items = getHist();
      if (q) items = items.filter(x => x.toLowerCase().includes(q) && x.toLowerCase() !== q); // filtra pelo que já foi digitado
      if (!items.length) { hideHist(); return; }
      histBox.innerHTML = ''; histItems = items.slice(); histRows = []; histSel = -1;
      items.forEach((v, idx) => {
        const row = document.createElement('div');
        row.style.cssText = 'display:flex;align-items:center;justify-content:space-between;gap:8px;padding:6px 8px;border-radius:5px;cursor:pointer;color:#dfeefb;font-size:12px;';
        // hover sincroniza com a seleção por teclado
        row.onmouseenter = () => { histSel = idx; applyHistHighlight(); };
        row.onmouseleave = () => { histSel = -1; applyHistHighlight(); };
        const txt = document.createElement('span');
        txt.textContent = v; txt.style.cssText = 'flex:1;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;';
        // mousedown + preventDefault: seleciona sem o blur esconder o menu antes do clique
        txt.onmousedown = (e) => { e.preventDefault(); commitHist(v); };
        const del = document.createElement('span');
        del.textContent = '×'; del.title = 'Remove from history';
        del.style.cssText = 'flex-shrink:0;color:#7fa8c4;font-size:16px;line-height:1;padding:0 4px;cursor:pointer;';
        del.onmouseenter = () => del.style.color = '#ff6b6b';
        del.onmouseleave = () => del.style.color = '#7fa8c4';
        del.onmousedown = (e) => { e.preventDefault(); e.stopPropagation(); delHist(v); renderHist(); };
        row.appendChild(txt); row.appendChild(del); histBox.appendChild(row); histRows.push(row);
      });
      histBox.style.display = 'block';
    };
    searchInput.addEventListener('focus', () => { if (!histSuppressed) renderHist(); }); // após rolar, foco sozinho não reabre
    searchInput.addEventListener('blur', () => { addHist(searchInput.value); setTimeout(hideHist, 150); }); // registra a busca ao sair
    // fechar o histórico ao rolar a tabela; só reabre ao digitar ou navegar com as setas
    rwxCloseFloaters.push(() => { hideHist(); histSuppressed = true; });
    searchInput.addEventListener('keydown', (e) => {
      const open = histBox.style.display !== 'none' && histRows.length > 0;
      if (e.key === 'ArrowDown') {
        histSuppressed = false;                        // setas reabrem o histórico
        if (!open) renderHist();                       // abre a lista se estiver fechada
        if (histRows.length) { e.preventDefault(); histSel = Math.min(histSel + 1, histRows.length - 1); applyHistHighlight(); }
      } else if (e.key === 'ArrowUp') {
        histSuppressed = false;
        if (!open) { renderHist(); if (histRows.length) { e.preventDefault(); histSel = histRows.length - 1; applyHistHighlight(); } }
        else { e.preventDefault(); histSel = Math.max(histSel - 1, 0); applyHistHighlight(); }
      } else if (e.key === 'Enter') {
        if (open && histSel >= 0) { e.preventDefault(); commitHist(histItems[histSel]); } // usa o item destacado
        else { addHist(searchInput.value); hideHist(); }
      } else if (e.key === 'Escape') {
        if (open) { e.preventDefault(); e.stopPropagation(); hideHist(); } // Esc só fecha a lista; a janela continua aberta
        // lista já fechada -> não trata: o Esc global fecha a janela
      }
    });

    const clearBtn = document.createElement('button');
    clearBtn.textContent = 'Clear';
    Object.assign(clearBtn.style, {
      padding: '0 12px',
      height: '30px',
      boxSizing: 'border-box',
      background: 'linear-gradient(135deg, #1a3a52 0%, #0f2838 100%)',
      color: '#88c0d0',
      border: '1px solid rgba(64, 169, 255, 0.3)',
      borderRadius: '4px',
      fontSize: '12px',
      cursor: 'pointer',
      fontWeight: 'bold',
      whiteSpace: 'nowrap',
      transition: 'all 0.3s'
    });

    clearBtn.onmouseenter = () => {
      clearBtn.style.background = 'linear-gradient(135deg, #2a4a62 0%, #1f3848 100%)';
      clearBtn.style.borderColor = '#40a9ff';
      clearBtn.style.boxShadow = '0 0 8px rgba(64, 169, 255, 0.4)';
    };
    clearBtn.onmouseleave = () => {
      clearBtn.style.background = 'linear-gradient(135deg, #1a3a52 0%, #0f2838 100%)';
      clearBtn.style.borderColor = 'rgba(64, 169, 255, 0.3)';
      clearBtn.style.boxShadow = 'none';
    };

    const manufacturers = getUniqueValues(allShips, 'manufacturer');
    const types = getUniqueValues(allShips, 'type');
    const statuses = getUniqueValues(allShips, 'status');

    const manufacturerLabel = document.createElement('label');
    manufacturerLabel.textContent = 'Manufacturer: ';
    manufacturerLabel.style.color = '#88c0d0';
    manufacturerLabel.style.fontSize = '12px';
    manufacturerLabel.style.fontWeight = '500';

    // estilo dos selects dos filtros no padrão do projeto (sem a seta nativa clara)
    if (!document.getElementById('rwx-filter-select-style')) {
      const fss = document.createElement('style'); fss.id = 'rwx-filter-select-style';
      const arrow = "data:image/svg+xml,%3Csvg%20xmlns='http://www.w3.org/2000/svg'%20width='10'%20height='6'%3E%3Cpath%20d='M1%201l4%204%204-4'%20fill='none'%20stroke='%2388c0d0'%20stroke-width='1.5'%20stroke-linecap='round'/%3E%3C/svg%3E";
      fss.textContent =
        "#filter-manufacturer,#filter-type,#filter-status,#filter-currency{-webkit-appearance:none!important;appearance:none!important;" +
        "background-image:url(\"" + arrow + "\")!important;background-repeat:no-repeat!important;background-position:right 9px center!important;padding-right:26px!important;}" +
        "#filter-manufacturer option,#filter-type option,#filter-status option,#filter-currency option{background:#0d2033;color:#e0f3ff;}";
      document.head.appendChild(fss);
    }
    const manufacturerSelect = document.createElement('select');
    manufacturerSelect.id = 'filter-manufacturer';
    Object.assign(manufacturerSelect.style, {
      padding: '6px 8px',
      background: 'rgba(16, 32, 48, 0.6)',
      color: '#e0f3ff',
      border: '1px solid rgba(64, 169, 255, 0.3)',
      borderRadius: '4px',
      fontSize: '12px',
      outline: 'none',
      cursor: 'pointer',
      transition: 'all 0.3s'
    });
    manufacturerSelect.innerHTML = '<option value="">All</option>' +
      manufacturers.map(m => `<option value="${m}">${m}</option>`).join('');

    manufacturerSelect.onfocus = () => manufacturerSelect.style.borderColor = '#40a9ff';
    manufacturerSelect.onblur = () => manufacturerSelect.style.borderColor = 'rgba(64, 169, 255, 0.3)';

    const typeLabel = document.createElement('label');
    typeLabel.textContent = 'Type: ';
    typeLabel.style.color = '#88c0d0';
    typeLabel.style.fontSize = '12px';
    typeLabel.style.fontWeight = '500';

    const typeSelect = document.createElement('select');
    typeSelect.id = 'filter-type';
    Object.assign(typeSelect.style, {
      padding: '6px 8px',
      background: 'rgba(16, 32, 48, 0.6)',
      color: '#e0f3ff',
      border: '1px solid rgba(64, 169, 255, 0.3)',
      borderRadius: '4px',
      fontSize: '12px',
      outline: 'none',
      cursor: 'pointer',
      transition: 'all 0.3s'
    });
    typeSelect.innerHTML = '<option value="">All</option>' +
      types.map(t => `<option value="${t}">${capitalizeFirstLetter(t)}</option>`).join('');

    typeSelect.onfocus = () => typeSelect.style.borderColor = '#40a9ff';
    typeSelect.onblur = () => typeSelect.style.borderColor = 'rgba(64, 169, 255, 0.3)';

    const statusLabel = document.createElement('label');
    statusLabel.textContent = 'Status: ';
    statusLabel.style.color = '#88c0d0';
    statusLabel.style.fontSize = '12px';
    statusLabel.style.fontWeight = '500';

    const statusSelect = document.createElement('select');
    statusSelect.id = 'filter-status';
    Object.assign(statusSelect.style, {
      padding: '6px 8px',
      background: 'rgba(16, 32, 48, 0.6)',
      color: '#e0f3ff',
      border: '1px solid rgba(64, 169, 255, 0.3)',
      borderRadius: '4px',
      fontSize: '12px',
      outline: 'none',
      cursor: 'pointer',
      transition: 'all 0.3s'
    });
    statusSelect.innerHTML = '<option value="">All</option>' +
      statuses.map(s => `<option value="${s}">${formatStatus(s)}</option>`).join('');

    statusSelect.onfocus = () => statusSelect.style.borderColor = '#40a9ff';
    statusSelect.onblur = () => statusSelect.style.borderColor = 'rgba(64, 169, 255, 0.3)';

    const currencyLabel = document.createElement('label');
    currencyLabel.textContent = 'Currency: ';
    currencyLabel.style.color = '#88c0d0';
    currencyLabel.style.fontSize = '12px';
    currencyLabel.style.fontWeight = '500';

    const currencySelect = document.createElement('select');
    currencySelect.id = 'filter-currency';
    Object.assign(currencySelect.style, {
      padding: '6px 8px',
      background: 'rgba(16, 32, 48, 0.6)',
      color: '#e0f3ff',
      border: '1px solid rgba(64, 169, 255, 0.3)',
      borderRadius: '4px',
      fontSize: '12px',
      outline: 'none',
      cursor: 'pointer',
      transition: 'all 0.3s'
    });
    currencySelect.innerHTML = '<option value="USD">USD</option><option value="EUR">EUR</option><option value="GBP">GBP</option>';

    currencySelect.onfocus = () => currencySelect.style.borderColor = '#40a9ff';
    currencySelect.onblur = () => currencySelect.style.borderColor = 'rgba(64, 169, 255, 0.3)';

    // botão de alternância: filtrar somente naves com Warbond disponível
    const wbBtn = document.createElement('button');
    wbBtn.id = 'filter-warbond';
    wbBtn.textContent = 'WB';
    wbBtn.title = 'Show only ships with Warbond available';
    Object.assign(wbBtn.style, {
      padding: '0 12px',
      height: '30px',
      boxSizing: 'border-box',
      background: 'linear-gradient(135deg, #1a3a52 0%, #0f2838 100%)',
      color: '#88c0d0',
      border: '1px solid rgba(64, 169, 255, 0.3)',
      borderRadius: '4px',
      fontSize: '12px',
      cursor: 'pointer',
      fontWeight: 'bold',
      whiteSpace: 'nowrap',
      transition: 'all 0.3s'
    });

    // estados visuais do botão WB (padrão apagado / ativo verde)
    const wbBtnOn = () => {
      wbBtn.style.background = 'linear-gradient(135deg, #1a7a2a 0%, #0f4a18 100%)';
      wbBtn.style.borderColor = '#00ff0a';
      wbBtn.style.color = '#00ff0a';
      wbBtn.title = 'Show all ships';
    };
    const wbBtnOff = () => {
      wbBtn.style.background = 'linear-gradient(135deg, #1a3a52 0%, #0f2838 100%)';
      wbBtn.style.borderColor = 'rgba(64, 169, 255, 0.3)';
      wbBtn.style.color = '#88c0d0';
      wbBtn.title = 'Show only ships with Warbond available';
    };

    wbBtn.onmouseenter = () => {
      if (!showOnlyWarbond) {
        wbBtn.style.background = 'linear-gradient(135deg, #2a4a62 0%, #1f3848 100%)';
        wbBtn.style.borderColor = '#40a9ff';
        wbBtn.style.boxShadow = '0 0 8px rgba(64, 169, 255, 0.4)';
      }
    };
    wbBtn.onmouseleave = () => {
      if (!showOnlyWarbond) {
        wbBtnOff();
        wbBtn.style.boxShadow = 'none';
      }
    };

    // substitui o popup nativo dos selects por um dropdown custom no estilo do projeto (igual ao
    // histórico). O <select> nativo fica oculto, mas segue como fonte do valor e dos eventos 'change'.
    function rwxStyleSelect(sel) {
      const wrap = document.createElement('div');
      wrap.style.cssText = 'position:relative;display:inline-block;';
      sel.style.display = 'none';
      wrap.appendChild(sel);
      const box = document.createElement('div');
      box.tabIndex = 0;
      // mesma altura (30px) e box-sizing dos demais controles da linha; border-box p/ a largura bater com o painel
      box.style.cssText = 'box-sizing:border-box;height:30px;display:flex;align-items:center;justify-content:space-between;gap:8px;padding:0 8px;background:rgba(16,32,48,0.6);color:#e0f3ff;border:1px solid rgba(64,169,255,0.3);border-radius:4px;font-size:12px;cursor:pointer;white-space:nowrap;transition:border-color .2s;outline:none;';
      const lbl = document.createElement('span');
      lbl.style.cssText = 'flex:1;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;';
      const arr = document.createElement('span');
      arr.style.cssText = 'flex-shrink:0;display:flex;';
      arr.innerHTML = '<svg width="10" height="6" style="display:block"><path d="M1 1l4 4 4-4" fill="none" stroke="#88c0d0" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round"/></svg>';
      box.appendChild(lbl); box.appendChild(arr); wrap.appendChild(box);
      const panel = document.createElement('div');
      panel.className = 'rwx-holo-select-panel';
      panel.style.cssText = 'box-sizing:border-box;position:absolute;top:calc(100% + 4px);left:0;z-index:2147483647;display:none;background:#0d2033;border:1px solid rgba(64,169,255,0.4);border-radius:6px;padding:4px;box-shadow:0 8px 24px rgba(0,0,0,0.5);max-height:260px;overflow-y:auto;overflow-x:hidden;white-space:nowrap;';
      wrap.appendChild(panel);
      const syncBox = () => { const o = sel.options[sel.selectedIndex]; lbl.textContent = o ? o.textContent : ''; };
      sel._syncBox = syncBox;
      let open = false;
      const build = () => {
        panel.innerHTML = '';
        [...sel.options].forEach((o, i) => {
          const sct = i === sel.selectedIndex;
          const row = document.createElement('div');
          row.style.cssText = `padding:6px 8px;border-radius:5px;cursor:pointer;font-size:12px;color:${sct ? '#40a9ff' : '#dfeefb'};background:${sct ? 'rgba(64,169,255,0.12)' : 'transparent'};`;
          row.textContent = o.textContent;
          row.onmouseenter = () => { if (i !== sel.selectedIndex) row.style.background = 'rgba(64,169,255,0.10)'; };
          row.onmouseleave = () => { if (i !== sel.selectedIndex) row.style.background = 'transparent'; };
          row.onmousedown = (e) => { e.preventDefault(); sel.selectedIndex = i; syncBox(); close(); sel.dispatchEvent(new Event('change', { bubbles: true })); };
          panel.appendChild(row);
        });
      };
      const openP = () => { build(); panel.style.display = 'block'; box.style.borderColor = '#40a9ff'; open = true; };
      const close = () => { panel.style.display = 'none'; box.style.borderColor = 'rgba(64,169,255,0.3)'; open = false; };
      rwxCloseFloaters.push(close); // fecha o dropdown ao rolar a tabela
      box.onclick = () => { open ? close() : openP(); };
      box.onkeydown = (e) => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); box.onclick(); } else if (e.key === 'Escape') close(); };
      document.addEventListener('mousedown', (e) => { if (open && !wrap.contains(e.target)) close(); }, true);
      // dimensiona box e painel pela opção MAIS LARGA (medição por canvas, independe de estar no DOM):
      // o select fica da largura da lista e o painel cresce em vez de gerar rolagem horizontal.
      const mg = (document.createElement('canvas')).getContext('2d');
      mg.font = '12px Electrolize, Arial, sans-serif';
      let maxw = 0; [...sel.options].forEach(o => { maxw = Math.max(maxw, mg.measureText(o.textContent).width); });
      // border-box: w cobre texto + padding(16) + gap(8) + seta(10) + borda(2) + pequena folga
      const w = Math.ceil(maxw) + 40;
      box.style.width = w + 'px';
      panel.style.width = w + 'px';
      syncBox();
      return wrap;
    }

    filters.appendChild(searchWrap);
    filters.appendChild(clearBtn);
    filters.appendChild(manufacturerLabel);
    filters.appendChild(rwxStyleSelect(manufacturerSelect));
    filters.appendChild(typeLabel);
    filters.appendChild(rwxStyleSelect(typeSelect));
    filters.appendChild(statusLabel);
    filters.appendChild(rwxStyleSelect(statusSelect));
    filters.appendChild(currencyLabel);
    filters.appendChild(rwxStyleSelect(currencySelect));
    filters.appendChild(wbBtn);

    statsContainer.appendChild(stats);
    statsContainer.appendChild(filters);
    content.appendChild(statsContainer);

    const tableContainer = document.createElement('div');
    tableContainer.className = 'rwx-table-container';
    tableContainer.id = 'rwx-scrollable-table';
    Object.assign(tableContainer.style, {
      flex: '1',
      minHeight: '0',
      overflow: 'auto',
      position: 'relative'
    });

    // ao rolar a tabela, fecha as listas flutuantes (histórico da busca + dropdowns dos filtros)
    tableContainer.addEventListener('scroll', () => { rwxCloseFloaters.forEach(fn => { try { fn(); } catch (e) {} }); }, { passive: true });

    // segurar e arrastar para rolar horizontalmente (não interfere no clique de expandir/botões)
    (() => {
      let down = false, startX = 0, startScroll = 0, dragged = false;
      tableContainer.addEventListener('mousedown', (e) => {
        if (e.button !== 0) return;
        if (e.target.closest('a, button, input, select')) return;              // ignora interativos
        if (tableContainer.scrollWidth <= tableContainer.clientWidth) return;   // nada a rolar na horizontal
        e.preventDefault();                                                     // não inicia seleção de texto ao arrastar
        down = true; dragged = false; startX = e.pageX; startScroll = tableContainer.scrollLeft;
      });
      tableContainer.addEventListener('mousemove', (e) => {
        if (!down) return;
        const dx = e.pageX - startX;
        if (!dragged && Math.abs(dx) > 4) { dragged = true; tableContainer.style.cursor = 'grabbing'; }
        if (dragged) { tableContainer.scrollLeft = startScroll - dx; e.preventDefault(); }
      });
      const endDrag = () => { down = false; tableContainer.style.cursor = ''; };
      tableContainer.addEventListener('mouseup', endDrag);
      tableContainer.addEventListener('mouseleave', endDrag);
      // se houve arraste, cancela o clique (evita expandir a nave sem querer)
      tableContainer.addEventListener('click', (e) => { if (dragged) { e.stopPropagation(); e.preventDefault(); dragged = false; } }, true);
    })();

    // estilo do pisca-pisca do Warbond disponível
    const wbBlinkStyleId = 'rwx-wb-blink-style';
    if (!document.getElementById(wbBlinkStyleId)) {
      const wbBlinkStyle = document.createElement('style');
      wbBlinkStyle.id = wbBlinkStyleId;
      wbBlinkStyle.textContent = `
        @keyframes rwx-wb-blink {
          0%, 100% { opacity: 1; }
          50% { opacity: 0.3; }
        }
        .rwx-wb-live {
          color: #00ff0a !important;
          animation: rwx-wb-blink 1.2s ease-in-out infinite;
        }
      `;
      document.head.appendChild(wbBlinkStyle);
    }

    const scrollbarStyleId = 'rwx-scrollbar-styles';
    const oldStyle = document.getElementById(scrollbarStyleId);
    if (oldStyle) oldStyle.remove();

    const scrollbarStyle = document.createElement('style');
    scrollbarStyle.id = scrollbarStyleId;
    scrollbarStyle.textContent = `
      .rwx-table-container::-webkit-scrollbar,
      #rwx-scrollable-table::-webkit-scrollbar {
        width: 12px !important;
        height: 12px !important;
      }

      .rwx-table-container::-webkit-scrollbar-track,
      #rwx-scrollable-table::-webkit-scrollbar-track {
        background: #0a1e2e !important;
        border-radius: 6px !important;
        border: 1px solid rgba(64, 169, 255, 0.2) !important;
      }

      .rwx-table-container::-webkit-scrollbar-thumb,
      #rwx-scrollable-table::-webkit-scrollbar-thumb {
        background: #1a4a6f !important;
        border-radius: 6px !important;
        border: 1px solid rgba(64, 169, 255, 0.4) !important;
        box-shadow: inset 0 0 6px rgba(64, 169, 255, 0.3) !important;
      }

      .rwx-table-container::-webkit-scrollbar-thumb:hover,
      #rwx-scrollable-table::-webkit-scrollbar-thumb:hover {
        background: #2a5a7f !important;
        border-color: #40a9ff !important;
        box-shadow: inset 0 0 10px rgba(64, 169, 255, 0.5) !important;
      }

      .rwx-table-container::-webkit-scrollbar-thumb:active,
      #rwx-scrollable-table::-webkit-scrollbar-thumb:active {
        background: #0f3552 !important;
      }

      .rwx-table-container::-webkit-scrollbar-corner,
      #rwx-scrollable-table::-webkit-scrollbar-corner {
        background: #0a1e2e !important;
      }

      .rwx-table-container,
      #rwx-scrollable-table {
        scrollbar-width: thin !important;
        scrollbar-color: #1a4a6f #0a1e2e !important;
      }
    `;

    document.head.appendChild(scrollbarStyle);

    const table = document.createElement('table');
    Object.assign(table.style, {
      width: 'max-content',   // cresce com as colunas -> habilita scroll horizontal
      minWidth: '100%',       // mas nunca menor que o container
      borderCollapse: 'collapse',
      fontSize: '12px'
    });

    const thead = document.createElement('thead');
    Object.assign(thead.style, {
      position: 'sticky',
      top: '0',
      zIndex: '10',
      boxShadow: '0 2px 4px rgba(0,0,0,0.3)'
    });

    // ======================= SISTEMA DE COLUNAS CONFIGURÁVEIS =======================
    // Colunas "perm" ficam congeladas à esquerda (★, imagem, Name); as demais podem ser
    // mostradas/ocultadas via menu de contexto (RMB no cabeçalho) e ganham scroll horizontal.
    const escCol = (s) => String(s == null ? '' : s).replace(/[&<>"]/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));
    const maxCompSize = (items) => { if (!Array.isArray(items)) return null; let mx = 0; items.forEach(c => { const s = parseInt(c && (c.size || c.component_size), 10); if (s > mx) mx = s; }); return mx || null; };
    const szTxt = (n) => n ? 'S' + n : '-';
    const HBG = 'linear-gradient(180deg, #1a4a6f 0%, #0f3552 100%)';
    // colunas fixas (congeladas): [id, largura EXATA]; left acumulado derivado disso.
    // img=74 p/ caber a imagem de 60px + padding/borda com box-sizing:border-box.
    const FROZEN = [['fav', 40], ['img', 74], ['name', 190]];
    const frozenLeft = (id) => { let l = 0; for (const [fid, w] of FROZEN) { if (fid === id) return l; l += w; } return 0; };
    const frozenW = (id) => { for (const [fid, w] of FROZEN) if (fid === id) return w; return null; };

    const COLUMN_DEFS = [
      { id: 'fav', perm: true, label: '★', align: 'center',
        cell: (s, c) => `<button class="fav-star" data-ship="${escCol(s.name)}" style="background:none;border:none;color:${c.isFavorite ? '#ffa726' : '#3a5a6f'};font-size:20px;cursor:pointer;padding:0;line-height:1;transition:all 0.2s;">★</button>` },
      { id: 'img', perm: true, label: '', align: 'left',
        cell: (s, c) => `<img src="${c.imgUrl}" style="width:60px;height:40px;object-fit:cover;border-radius:4px;display:block;border:1px solid rgba(64,169,255,0.2);" onerror="this.src='data:image/svg+xml,%3Csvg xmlns=%22http://www.w3.org/2000/svg%22 width=%2260%22 height=%2240%22%3E%3Crect fill=%22%23102030%22 width=%2260%22 height=%2240%22/%3E%3Ctext x=%2250%25%22 y=%2250%25%22 dominant-baseline=%22middle%22 text-anchor=%22middle%22 fill=%22%2340a9ff%22 font-size=%229%22%3E--%3C/text%3E%3C/svg%3E'" />` },
      { id: 'name', perm: true, label: 'Name', align: 'left', sort: 'name',
        cell: (s) => `<div style="font-weight:bold;color:#40a9ff;font-size:13px;">${escCol(s.name)}</div><div style="color:#88c0d0;font-size:10px;">${escCol(s.focus || '-')}</div>` },
      { id: 'manufacturer', def: true, label: 'Manufacturer', align: 'left', sort: 'manufacturer', cell: (s) => escCol(s.manufacturer?.name || '-') },
      { id: 'type', def: true, label: 'Type', align: 'left', sort: 'type', cell: (s) => escCol(capitalizeFirstLetter(s.type) || '-') },
      { id: 'status', def: true, label: 'Status', align: 'center', sort: 'status',
        cell: (s, c) => `<span style="background:${c.statusColor};color:#fff;padding:3px 6px;border-radius:3px;font-size:10px;font-weight:bold;white-space:nowrap;display:inline-block;box-shadow:0 2px 4px rgba(0,0,0,0.3);">${formatStatus(s.production_status)}</span>` },
      { id: 'cargo', def: true, label: 'Cargo', align: 'center', sort: 'cargo', cell: (s) => s.cargocapacity || '-' },
      { id: 'crew', def: true, label: 'Crew', align: 'center', sort: 'crew', cell: (s) => s.max_crew || '-' },
      { id: 'auec', def: true, label: 'Price [ aUEC ]', align: 'right', nowrap: true, sort: 'auec', cell: (s, c) => c.auecFormatted },
      { id: 'msrp', def: true, label: 'Price [ USD ]', align: 'right', nowrap: true, sort: 'msrp', color: '#ffa726', headId: 'price-header', cell: (s, c) => c.msrpFormatted },
      { id: 'warbond', def: true, label: 'Warbond', align: 'right', nowrap: true, sort: 'warbond', wbLive: true, cell: (s, c) => c.warbondFormatted },
      { id: 'savings', def: true, label: 'Savings', align: 'right', nowrap: true, sort: 'savings', wbLive: true, cell: (s, c) => c.savingsFormatted },
      // --- extras (ocultas por padrão), para comparação entre naves ---
      { id: 'size', label: 'Size', align: 'center', sort: 'size', sortVal: (s) => s.size || '', cell: (s) => escCol(capitalizeFirstLetter(s.size) || '-') },
      { id: 'length', label: 'Length', align: 'right', nowrap: true, sort: 'length', sortVal: (s) => s.length || 0, cell: (s) => s.length ? s.length + ' m' : '-' },
      { id: 'beam', label: 'Beam', align: 'right', nowrap: true, sort: 'beam', sortVal: (s) => s.beam || 0, cell: (s) => s.beam ? s.beam + ' m' : '-' },
      { id: 'height', label: 'Height', align: 'right', nowrap: true, sort: 'height', sortVal: (s) => s.height || 0, cell: (s) => s.height ? s.height + ' m' : '-' },
      { id: 'mass', label: 'Mass', align: 'right', nowrap: true, sort: 'mass', sortVal: (s) => s.mass || 0, cell: (s) => s.mass ? s.mass.toLocaleString() + ' kg' : '-' },
      { id: 'scm', label: 'SCM', align: 'right', nowrap: true, sort: 'scm', sortVal: (s) => s.scm_speed || 0, cell: (s) => s.scm_speed ? s.scm_speed + ' m/s' : '-' },
      { id: 'boost', label: 'Boost', align: 'right', nowrap: true, sort: 'boost', sortVal: (s) => s.afterburner_speed || 0, cell: (s) => s.afterburner_speed ? s.afterburner_speed + ' m/s' : '-' },
      { id: 'pitch', label: 'Pitch', align: 'right', nowrap: true, sort: 'pitch', sortVal: (s) => s.pitch_max || 0, cell: (s) => s.pitch_max ? s.pitch_max + '°/s' : '-' },
      { id: 'yaw', label: 'Yaw', align: 'right', nowrap: true, sort: 'yaw', sortVal: (s) => s.yaw_max || 0, cell: (s) => s.yaw_max ? s.yaw_max + '°/s' : '-' },
      { id: 'roll', label: 'Roll', align: 'right', nowrap: true, sort: 'roll', sortVal: (s) => s.roll_max || 0, cell: (s) => s.roll_max ? s.roll_max + '°/s' : '-' },
      { id: 'hull_hp', label: 'Hull HP', align: 'right', nowrap: true, sort: 'hull_hp', sortVal: (s) => s.hull_hp || 0, cell: (s) => s.hull_hp ? s.hull_hp.toLocaleString() : '-' },
      { id: 'shield_hp', label: 'Shield HP', align: 'right', nowrap: true, sort: 'shield_hp', sortVal: (s) => s.shield_hp || 0, cell: (s) => s.shield_hp ? s.shield_hp.toLocaleString() : '-' },
      { id: 'qfuel', label: 'QT Fuel', align: 'right', nowrap: true, sort: 'qfuel', sortVal: (s) => s.quantum_fuel_tanks || 0, cell: (s) => s.quantum_fuel_tanks ? s.quantum_fuel_tanks.toLocaleString() : '-' },
      { id: 'hfuel', label: 'H Fuel', align: 'right', nowrap: true, sort: 'hfuel', sortVal: (s) => s.hydrogen_fuel_tanks || 0, cell: (s) => s.hydrogen_fuel_tanks ? s.hydrogen_fuel_tanks.toLocaleString() : '-' },
      { id: 'wsize', label: 'Weapons Size', align: 'center', nowrap: true, sort: 'wsize', sortVal: (s) => maxCompSize(s.compiled?.RSIWeapon?.weapons) || 0, cell: (s) => szTxt(maxCompSize(s.compiled?.RSIWeapon?.weapons)) },
      { id: 'link', def: true, label: 'Link', align: 'center',
        cell: (s) => `<a class="rwx-go-btn" href="https://robertsspaceindustries.com${s.url}" target="_blank" style="display:inline-block;padding:4px 10px;background:linear-gradient(180deg, #1a4a6f 0%, #0f3552 100%);color:#40a9ff;text-decoration:none;border-radius:3px;font-size:10px;font-weight:bold;border:1px solid rgba(64,169,255,0.3);transition:all 0.3s;">Go</a>` }
    ];

    // visibilidade persistida (localStorage)
    const COLS_KEY = 'rwx_visible_columns';
    const defaultVisible = () => new Set(COLUMN_DEFS.filter(d => d.perm || d.def).map(d => d.id));
    let visibleCols;
    try { const sv = JSON.parse(localStorage.getItem(COLS_KEY)); visibleCols = (sv && Array.isArray(sv)) ? new Set(sv) : defaultVisible(); }
    catch (e) { visibleCols = defaultVisible(); }
    COLUMN_DEFS.forEach(d => { if (d.perm) visibleCols.add(d.id); }); // fixas sempre presentes
    const saveVisibleCols = () => { try { localStorage.setItem(COLS_KEY, JSON.stringify([...visibleCols])); } catch (e) {} };
    const activeCols = () => COLUMN_DEFS.filter(d => d.perm || visibleCols.has(d.id));

    const thStyle = (d) => {
      let st = `padding:8px;text-align:${d.align || 'left'};position:sticky;top:0;background:${HBG};border-right:1px solid rgba(64,169,255,0.2);`;
      if (d.nowrap) st += 'white-space:nowrap;';
      if (d.perm) { const w = frozenW(d.id); st += `left:${frozenLeft(d.id)}px;z-index:6;box-sizing:border-box;width:${w}px;min-width:${w}px;max-width:${w}px;overflow:${d.id === 'fav' ? 'visible' : 'hidden'};`; } // fav: overflow visível p/ o badge de contagem
      else st += 'z-index:4;';
      if (d.sort || d.id === 'fav') st += 'cursor:pointer;user-select:none;'; // fav: célula inteira clicável (alterna favoritos)
      return st;
    };
    const tdStyle = (d) => {
      let st = `padding:6px;text-align:${d.align || 'left'};border-right:1px solid rgba(64,169,255,0.1);`;
      if (d.nowrap) st += 'white-space:nowrap;';
      if (d.color) st += `color:${d.color};font-weight:bold;font-size:11px;`;
      else if (['cargo', 'crew', 'auec', 'warbond', 'savings'].includes(d.id)) st += 'color:#88c0d0;font-weight:bold;font-size:11px;';
      else st += 'color:#d0e7f5;font-size:12px;';
      if (d.perm) { const w = frozenW(d.id); st += `position:sticky;left:${frozenLeft(d.id)}px;z-index:2;background:var(--row-bg);transition:background 0.2s;box-sizing:border-box;width:${w}px;min-width:${w}px;max-width:${w}px;overflow:hidden;`; }
      return st;
    };
    function buildHeaderHTML() {
      const cells = activeCols().map(d => {
        const idAttr = d.headId ? ` id="${d.headId}"` : '';
        const sortAttr = d.sort ? ` data-sort="${d.sort}"` : '';
        const ind = d.sort ? ` <span class="sort-indicator">${currentSort.column === d.sort ? (currentSort.ascending ? '▲' : '▼') : ''}</span>` : '';
        // label da coluna de preço acompanha a moeda selecionada
        let label = (d.id === 'msrp') ? `Price [ ${currencySelect.value} ]` : d.label;
        // coluna de favoritos: o cabeçalho ★ é o próprio botão de alternância (mostrar só favoritos), com contador no canto
        if (d.id === 'fav') {
          const n = favoriteShips.size, active = showOnlyFavorites;
          label = `<button id="rwx-fav-toggle" type="button" title="${active ? 'Show all ships' : 'Show favorites'}" style="position:relative;background:none;border:none;color:${active ? '#ffa726' : '#88c0d0'};font-size:24px;line-height:1;cursor:pointer;padding:0;transition:color .2s;">★<span id="rwx-fav-count" style="position:absolute;top:-11px;right:-12px;min-width:12px;height:12px;padding:0 2px;box-sizing:border-box;background:#ffa726;color:#0a1623;border-radius:6px;font:bold 8px Arial,sans-serif;line-height:12px;text-align:center;display:${n ? 'block' : 'none'};">${n}</span></button>`;
        }
        return `<th${idAttr} data-col="${d.id}"${sortAttr} style="${thStyle(d)}">${label}${ind}</th>`;
      }).join('');
      return `<tr style="color:#e0f3ff;">${cells}</tr>`;
    }
    function buildRowCells(ship, ctx) {
      return activeCols().map(d => {
        const wb = (d.wbLive && ctx.warbondAvailable) ? ' class="rwx-wb-live"' : '';
        return `<td data-col="${d.id}"${wb} style="${tdStyle(d)}">${d.cell(ship, ctx)}</td>`;
      }).join('');
    }
    // (re)liga o clique/hover da estrela de favorito de uma linha — usado no render e no rebuild de colunas
    function wireFavStar(tr) {
      const favStar = tr.querySelector('.fav-star');
      if (!favStar) return;
      favStar.addEventListener('click', (e) => {
        e.stopPropagation();
        const shipName = favStar.getAttribute('data-ship');
        toggleFavorite(shipName);
        const isFav = favoriteShips.has(shipName);
        favStar.style.color = isFav ? '#ffa726' : '#3a5a6f';
        updateFavToggle();
        if (showOnlyFavorites && !isFav) applyFilters();
      });
      favStar.onmouseenter = () => { favStar.style.transform = 'scale(1.3)'; };
      favStar.onmouseleave = () => { favStar.style.transform = 'scale(1)'; };
    }
    // recompõe as colunas SEM recolher as naves expandidas: refaz o cabeçalho, as células de cada
    // linha (preservando estado/expansão) e o colSpan das linhas de detalhe.
    function rebuildColumnsInPlace() {
      thead.innerHTML = buildHeaderHTML();
      wireHeader();
      const n = activeCols().length;
      tbody.querySelectorAll('tr').forEach(tr => {
        if (tr.classList.contains('details-row')) { const td = tr.querySelector('td'); if (td) td.colSpan = n; return; }
        if (tr._ship) { tr._ctx.isFavorite = favoriteShips.has(tr._ship.name); tr.innerHTML = buildRowCells(tr._ship, tr._ctx); wireFavStar(tr); }
      });
    }
    // menu de contexto (RMB) com checklist de colunas
    function showColumnMenu(x, y) {
      document.getElementById('rwx-col-menu')?.remove();
      // scrollbar fina e discreta do menu (injetada uma vez)
      if (!document.getElementById('rwx-col-menu-style')) {
        const ms = document.createElement('style');
        ms.id = 'rwx-col-menu-style';
        ms.textContent = `
          #rwx-col-menu{ scrollbar-width: thin; scrollbar-color: rgba(64,169,255,0.4) transparent; }
          #rwx-col-menu::-webkit-scrollbar{ width:6px; height:6px; }
          #rwx-col-menu::-webkit-scrollbar-track{ background:transparent; }
          #rwx-col-menu::-webkit-scrollbar-thumb{ background:rgba(64,169,255,0.35); border-radius:3px; }
          #rwx-col-menu::-webkit-scrollbar-thumb:hover{ background:rgba(64,169,255,0.6); }
          #rwx-col-menu .rwx-ccu-cb{ appearance:none;-webkit-appearance:none;margin:0;width:16px;height:16px;flex-shrink:0;border:1px solid rgba(64,169,255,0.5);border-radius:4px;background:rgba(16,32,48,0.6);cursor:pointer;position:relative;transition:all .2s; }
          #rwx-col-menu .rwx-ccu-cb:hover{ border-color:#40a9ff; }
          #rwx-col-menu .rwx-ccu-cb:checked{ background:#40a9ff;border-color:#40a9ff; }
          #rwx-col-menu .rwx-ccu-cb:checked::after{ content:"";position:absolute;left:5px;top:2px;width:3px;height:7px;border:solid #0a1420;border-width:0 2px 2px 0;transform:rotate(45deg); }
        `;
        document.head.appendChild(ms);
      }
      const menu = document.createElement('div');
      menu.id = 'rwx-col-menu';
      Object.assign(menu.style, { position: 'fixed', zIndex: '2147483647', background: '#0d2033', border: '1px solid rgba(64,169,255,0.4)', borderRadius: '8px', padding: '8px', boxShadow: '0 8px 24px rgba(0,0,0,0.5)', maxHeight: '70vh', overflowY: 'auto', minWidth: '190px', font: '12px Segoe UI,Arial,sans-serif', color: '#dfeefb' });
      const title = document.createElement('div');
      title.textContent = 'Columns';
      title.style.cssText = 'color:#40a9ff;font-weight:bold;text-transform:uppercase;font-size:10px;letter-spacing:1px;padding:2px 6px 8px;border-bottom:1px solid rgba(64,169,255,0.2);margin-bottom:6px;';
      menu.appendChild(title);
      COLUMN_DEFS.filter(d => !d.perm).forEach(d => {
        const row = document.createElement('label');
        row.style.cssText = 'display:flex;align-items:center;gap:8px;padding:4px 6px;border-radius:5px;cursor:pointer;white-space:nowrap;';
        row.onmouseenter = () => row.style.background = 'rgba(64,169,255,0.12)';
        row.onmouseleave = () => row.style.background = 'transparent';
        const cb = document.createElement('input');
        cb.type = 'checkbox'; cb.className = 'rwx-ccu-cb'; cb.checked = visibleCols.has(d.id); // checkbox no padrão do projeto
        cb.onchange = () => { if (cb.checked) visibleCols.add(d.id); else visibleCols.delete(d.id); saveVisibleCols(); rebuildColumnsInPlace(); };
        const lbl = document.createElement('span'); lbl.textContent = d.label || d.id;
        row.appendChild(cb); row.appendChild(lbl); menu.appendChild(row);
      });
      document.body.appendChild(menu);
      const r = menu.getBoundingClientRect();
      menu.style.left = Math.max(8, Math.min(x, innerWidth - r.width - 8)) + 'px';
      menu.style.top = Math.max(8, Math.min(y, innerHeight - r.height - 8)) + 'px';
      const close = (ev) => { if (!menu.contains(ev.target)) { menu.remove(); document.removeEventListener('mousedown', close, true); } };
      setTimeout(() => document.addEventListener('mousedown', close, true), 0);
    }
    // sincroniza a aparência do botão ★ do cabeçalho (cor ativa + contador de favoritos)
    function updateFavToggle() {
      const btn = thead.querySelector('#rwx-fav-toggle');
      if (!btn) return;
      btn.style.color = showOnlyFavorites ? '#ffa726' : '#88c0d0';
      const tip = showOnlyFavorites ? 'Show all ships' : 'Show favorites';
      btn.title = tip;
      const th = btn.closest('th'); if (th) th.title = tip;   // tooltip na célula inteira, não só no ícone
      const badge = btn.querySelector('#rwx-fav-count');
      if (badge) { const n = favoriteShips.size; badge.textContent = n; badge.style.display = n ? 'block' : 'none'; }
    }
    function wireHeader() {
      thead.querySelectorAll('th[data-sort]').forEach(header => {
        header.addEventListener('click', () => {
          const column = header.getAttribute('data-sort');
          if (currentSort.column === column) currentSort.ascending = !currentSort.ascending;
          else { currentSort.column = column; currentSort.ascending = true; }
          thead.querySelectorAll('.sort-indicator').forEach(si => si.textContent = '');
          const ind = header.querySelector('.sort-indicator'); if (ind) ind.textContent = currentSort.ascending ? '▲' : '▼';
          saveSettings();
          applyFilters();
        });
      });
      // cabeçalho de favoritos: a CÉLULA inteira alterna "mostrar só favoritos" (não só o ícone ★)
      const favTh = thead.querySelector('th[data-col="fav"]');
      if (favTh) favTh.addEventListener('click', (e) => {
        e.stopPropagation();
        showOnlyFavorites = !showOnlyFavorites;
        updateFavToggle();
        saveSettings();
        applyFilters();
      });
      updateFavToggle();
      const hrow = thead.querySelector('tr');
      if (hrow) hrow.addEventListener('contextmenu', (e) => { e.preventDefault(); showColumnMenu(e.clientX, e.clientY); });
    }
    function rebuildColumns() {
      thead.innerHTML = buildHeaderHTML();
      wireHeader();
      applyFilters();
    }

    thead.innerHTML = buildHeaderHTML();
    table.appendChild(thead);
    wireHeader();

    const tbody = document.createElement('tbody');

    function renderShipsTable(shipsToRender, tbodyElement) {
      tbodyElement.innerHTML = '';

      function createDetailsRow(ship, parentIndex) {
        const detailsRow = document.createElement('tr');
        detailsRow.classList.add('details-row');
        Object.assign(detailsRow.style, {
          background: 'rgba(10, 30, 46, 0.8)',
          borderBottom: '2px solid rgba(64, 169, 255, 0.3)'
        });

        const detailsCell = document.createElement('td');
        detailsCell.colSpan = activeCols().length; // acompanha o nº de colunas visíveis
        detailsCell.style.padding = '0'; // padding vai no container sticky (evita derrapagem do grude)

        const detailsContainer = document.createElement('div');
        detailsContainer.style.display = 'flex';
        detailsContainer.style.flexDirection = 'column';
        detailsContainer.style.gap = '5px';
        // mantém a área expandida FIXA (não rola horizontalmente junto com as colunas):
        // gruda à esquerda (left:0 sem padding no td -> sem derrapagem) na largura visível.
        detailsContainer.style.position = 'sticky';
        detailsContainer.style.left = '0';
        detailsContainer.style.boxSizing = 'border-box';
        detailsContainer.style.padding = '10px';
        // clipa qualquer sobra de sub-pixel do conteúdo interno (ex.: SVG do gráfico) para não
        // gerar aquela barra horizontal discreta que "anda" uns px dentro da área expandida.
        detailsContainer.style.overflowX = 'hidden';
        const _vw = tableContainer.clientWidth;
        if (_vw) detailsContainer.style.width = _vw + 'px';
        // Mede DEPOIS de inserir e remove exatamente o overflow horizontal residual que esta linha
        // expandida cria (aquela barrinha de ~3px que "anda"). Limitado a 24px para não brigar com
        // o scroll horizontal legítimo das colunas (que é bem maior quando a tabela não cabe).
        requestAnimationFrame(() => {
          try {
            if (!detailsRow.isConnected) return;
            const w = tableContainer.clientWidth;
            if (w) detailsContainer.style.width = w + 'px';
            const over = tableContainer.scrollWidth - tableContainer.clientWidth;
            if (over > 0 && over <= 24) detailsContainer.style.width = (tableContainer.clientWidth - over) + 'px';
          } catch (e) {}
        });

        // Adicionar animação
        if (!document.getElementById('rwx-details-animation')) {
          const style = document.createElement('style');
          style.id = 'rwx-details-animation';
          style.textContent = `
            @keyframes slideDown {
              from {
                opacity: 0;
                transform: translateY(-10px);
              }
              to {
                opacity: 1;
                transform: translateY(0);
              }
            }
          `;
          document.head.appendChild(style);
        }

        detailsContainer.style.animation = 'slideDown 0.3s ease-out';

        // ========== ESTILOS DA ÁREA EXPANDIDA (injetados uma vez) ==========
        if (!document.getElementById('rwx-expanded-styles')) {
          const expStyle = document.createElement('style');
          expStyle.id = 'rwx-expanded-styles';
          expStyle.textContent = `
            /* specs compactas */
            .rwx-exp-specs{ width:260px; flex-shrink:0; background:rgba(16,32,48,.45); border:1px solid rgba(64,169,255,.15); border-radius:8px; padding:12px; box-sizing:border-box; }
            .rwx-exp-kpis{ display:grid; grid-template-columns:1fr 1fr; gap:8px; margin-bottom:12px; }
            .rwx-exp-kpi{ background:linear-gradient(160deg,rgba(64,169,255,.12),rgba(64,169,255,.03)); border:1px solid rgba(64,169,255,.2); border-radius:7px; padding:8px 10px; text-align:center; }
            .rwx-exp-kpi-val{ font-size:17px; font-weight:700; color:#eaf6ff; letter-spacing:.3px; }
            .rwx-exp-kpi-unit{ font-size:10px; font-weight:600; color:#7fa8c4; margin-left:1px; }
            .rwx-exp-kpi-lbl{ font-size:9px; text-transform:uppercase; letter-spacing:1px; color:#6b8da6; margin-top:2px; }
            .rwx-exp-spgrid{ display:flex; flex-direction:column; }
            .rwx-exp-sp-row{ display:flex; justify-content:space-between; gap:10px; padding:5px 2px; border-bottom:1px solid rgba(64,169,255,.08); font-size:11.5px; }
            .rwx-exp-sp-row:last-child{ border-bottom:none; }
            .rwx-exp-sp-l{ color:#6b8da6; }
            .rwx-exp-sp-v{ color:#dceaf5; font-weight:600; text-align:right; }
            /* painéis de categoria */
            .rwx-exp-cats{ display:grid; grid-template-columns:repeat(auto-fit,minmax(250px,1fr)); gap:12px; }
            .rwx-exp-cat{ background:rgba(16,32,48,.4); border:1px solid rgba(64,169,255,.12); border-top:2px solid var(--rwx-accent); border-radius:8px; padding:10px 11px 12px; }
            .rwx-exp-cat-head{ margin:0 0 10px; font-size:12px; font-weight:800; letter-spacing:1.2px; text-transform:uppercase; color:var(--rwx-accent); }
            /* grupos */
            .rwx-exp-grp{ margin-bottom:11px; }
            .rwx-exp-grp:last-child{ margin-bottom:0; }
            .rwx-exp-grp-head{ display:flex; align-items:center; gap:7px; margin-bottom:5px; }
            .rwx-exp-grp-title{ font-size:10px; text-transform:uppercase; letter-spacing:.8px; color:#88a7bf; font-weight:700; }
            .rwx-exp-grp-count{ font-size:9px; font-weight:700; color:#cfe6f5; background:rgba(64,169,255,.16); border:1px solid rgba(64,169,255,.25); border-radius:10px; padding:0 6px; line-height:15px; min-width:15px; text-align:center; }
            /* slot de componente */
            .rwx-exp-grp-rows{ display:flex; flex-direction:column; gap:5px; }
            .rwx-exp-slot{ display:flex; align-items:center; gap:9px; background:rgba(10,22,34,.55); border:1px solid rgba(64,169,255,.1); border-radius:6px; padding:6px 8px; }
            .rwx-exp-mult{ flex-shrink:0; width:22px; text-align:right; font-size:13px; font-weight:800; color:#eaf6ff; letter-spacing:.2px; }
            .rwx-exp-slot-main{ flex:1; min-width:0; }
            .rwx-exp-slot-name{ font-size:11.5px; font-weight:600; color:#dfeefb; line-height:1.25; }
            .rwx-exp-slot-manu{ font-size:9.5px; color:#6b8da6; margin-top:1px; }
            .rwx-exp-slot-pills{ display:flex; gap:4px; flex-shrink:0; }
            /* badge de tamanho (S1..S5) */
            .rwx-exp-szb{ flex-shrink:0; width:30px; height:30px; border-radius:7px; display:flex; align-items:center; justify-content:center; font-size:12px; font-weight:800; letter-spacing:.3px; border:1px solid; background:#1f4d6b; border-color:#3a7ca5; color:#9fd0ec; box-shadow:inset 0 0 8px rgba(0,0,0,.25); }
            .rwx-exp-szb-none{ background:#16283a; border-color:#2a4256; color:#5a7488; font-weight:600; }
            /* pills qty/mounts */
            .rwx-exp-pill{ font-size:9px; text-transform:uppercase; letter-spacing:.4px; color:#9fc4dd; background:rgba(64,169,255,.1); border:1px solid rgba(64,169,255,.18); border-radius:5px; padding:2px 5px; white-space:nowrap; }
            .rwx-exp-pill b{ color:#eaf6ff; font-size:10px; }
            .rwx-exp-pill-mnt{ color:#9fd9c4; background:rgba(64,196,160,.1); border-color:rgba(64,196,160,.2); }
            .rwx-exp-pill-mnt b{ color:#d6f5ea; }
          `;
          document.head.appendChild(expStyle);
        }

        // ========== CARD DE ESPECIFICAÇÕES (compacto, com KPIs) ==========
        const specsGrid = document.createElement('div');
        specsGrid.className = 'rwx-exp-specs';

        // KPIs de destaque — só renderizam quando o valor existe
        const rwxKpi = (v, unit, lbl) => {
          if (v === null || v === undefined || v === '' || v === '-') return '';
          const val = (typeof v === 'number') ? v.toLocaleString() : v;
          return `<div class="rwx-exp-kpi"><div class="rwx-exp-kpi-val">${val}<span class="rwx-exp-kpi-unit">${unit || ''}</span></div><div class="rwx-exp-kpi-lbl">${lbl}</div></div>`;
        };
        const kpisHtml = [
          rwxKpi(ship.scm_speed, ' m/s', 'SCM'),
          rwxKpi(ship.afterburner_speed, ' m/s', 'Boost'),
          rwxKpi(ship.max_crew, '', 'Crew'),
          rwxKpi(ship.cargocapacity, ' SCU', 'Cargo')
        ].filter(Boolean).join('');

        // linhas label/valor — valores ausentes são omitidos (mantém o card enxuto)
        const specRows = [
          ['Type', capitalizeFirstLetter(ship.type)],
          ['Size', capitalizeFirstLetter(ship.size)],
          ['Focus', ship.focus],
          ['Status', formatStatus(ship.production_status)],
          ['Length', ship.length ? `${ship.length} m` : null],
          ['Beam', ship.beam ? `${ship.beam} m` : null],
          ['Height', ship.height ? `${ship.height} m` : null],
          ['Mass', ship.mass ? `${ship.mass.toLocaleString()} kg` : null],
          ['Max Speed', ship.max_speed ? `${ship.max_speed} m/s` : null],
          ['Pitch', ship.pitch_max ? `${ship.pitch_max}°/s` : null],
          ['Yaw', ship.yaw_max ? `${ship.yaw_max}°/s` : null],
          ['Roll', ship.roll_max ? `${ship.roll_max}°/s` : null],
          ['Hull HP', ship.hull_hp ? ship.hull_hp.toLocaleString() : null],
          ['Shield HP', ship.shield_hp ? ship.shield_hp.toLocaleString() : null],
          ['Quantum Fuel', ship.quantum_fuel_tanks ? ship.quantum_fuel_tanks.toLocaleString() : null],
          ['Hydrogen Fuel', ship.hydrogen_fuel_tanks ? ship.hydrogen_fuel_tanks.toLocaleString() : null],
          ['Container', getContainerSizes(ship.name)],
          ['Hangar', getPadType(ship.name)]
        ].filter(([, v]) => v !== null && v !== undefined && v !== '' && v !== '-');

        const specRowsHtml = specRows.map(([label, value]) =>
          `<div class="rwx-exp-sp-row"><span class="rwx-exp-sp-l">${label}</span><span class="rwx-exp-sp-v">${value}</span></div>`
        ).join('');

        specsGrid.innerHTML =
          (kpisHtml ? `<div class="rwx-exp-kpis">${kpisHtml}</div>` : '') +
          `<div class="rwx-exp-spgrid">${specRowsHtml}</div>`;

        // ========== MODIFIED INFO (topo, alinhado à direita) ==========
        if (ship.time_modified || ship['time_modified.unfiltered']) {
          const modifiedInfo = document.createElement('div');
          Object.assign(modifiedInfo.style, {
            textAlign: 'right',
            color: '#6b8da6',
            fontSize: '11px',
            fontStyle: 'italic'
          });
          
          const timeText = ship.time_modified || '-';
          const dateText = ship['time_modified.unfiltered'] || '';
          
          modifiedInfo.innerHTML = `Modified: ${timeText} ${dateText ? ` [ ${dateText} ]` : ''}`;
          
          detailsContainer.appendChild(modifiedInfo);
        }

        // ========== PRODUCTION NOTE (se existir) ==========
        if (ship.production_note) {
          const productionNoteSection = document.createElement('div');
          Object.assign(productionNoteSection.style, {
            background: 'rgba(255, 152, 0, 0.15)',
            border: '1px solid rgba(255, 152, 0, 0.3)',
            borderLeft: '3px solid #ff9800',
            borderRadius: '6px',
            padding: '12px 15px',
            marginBottom: '12px'
          });
          
          productionNoteSection.innerHTML = `
            <div style="display: flex; align-items: center; gap: 8px; margin-bottom: 6px;">
              <span style="font-size: 16px;">⚠️</span>
              <h4 style="margin: 0; color: #ff9800; font-size: 12px; font-weight: bold; text-transform: uppercase; letter-spacing: 0.5px;">
                Production Note
              </h4>
            </div>
            <p style="color: #ffd699; font-size: 11px; line-height: 1.5; margin: 0;">
              ${ship.production_note}
            </p>
          `;
          
          detailsContainer.appendChild(productionNoteSection);
        }

        // ========== DESCRIÇÃO (CARD) ==========
        let descriptionHtml = '';
        if (ship.description) {
          descriptionHtml = `
            <div style="background: rgba(16, 32, 48, 0.5); border-radius: 6px; padding: 12px; border-left: 3px solid #40a9ff;">
              <h4 style="margin: 0 0 8px 0; color: #40a9ff; font-size: 13px; font-weight: bold; text-transform: uppercase;">
                Description
              </h4>
              <p style="color: #d0e7f5; font-size: 12px; line-height: 1.6; margin: 0;">${ship.description}</p>
            </div>
          `;
        }

        // (specsGrid é posicionado na seção "SPECS + COMPONENTS", ao lado da tabela de componentes)

        // ==========================================

        // Função para formatar nomes de terminais
        function formatTerminalName(terminal) {
          if (!terminal) return 'Unknown';
          
          // Mapeamento de padrões usando regex
          const patterns = [
            // New Deal (Lorville)
            { regex: /^New Deal.*Lorville$/i, format: 'Lorville ≫ New Deal' },
            
            // Astro Armada (Area18)
            { regex: /^Astro Armada$/i, format: 'Area18 ≫ Astro Armada' },
            
            // New Deal Crusader / Crusader Showroom / Orison
            { regex: /New Deal.*Crusader|Crusader.*Showroom|Orison/i, format: 'Orison ≫ Showroom' },
            
            // Buy and Fly (Ruin Station) - todas as variações
            { regex: /Buy.*Fly.*(Ruin|Checkmate|Orbituary)/i, format: 'Ruin Station ≫ Buy and Fly' },
            
            // Teach's (Levski)
            { regex: /Teach'?s.*Levski|Levski.*Teach'?s/i, format: "Levski ≫ Teach's Ship Shop" }
          ];
          
          // Tentar encontrar padrão correspondente
          for (const pattern of patterns) {
            if (pattern.regex.test(terminal)) {
              return pattern.format;
            }
          }
          
          // Se não encontrou padrão, retornar original
          return terminal;
        }

        // Validar se deve mostrar aUEC (mesma validação)
        const shouldShowAUEC = (() => {
          const auec = auecPricesData?.[ship.name];
          const msrp = pricesData?.[ship.name]?.msrp;
          if (!auec) return false;
          if (msrp && (msrp / 100 * 1000 > auec)) return false;
          return true;
        })();

        // ========== TABELA DE LOCAIS DE COMPRA aUEC ==========
        let buyLocationsHtml = '';
        if (uexAPI && shouldShowAUEC) {
          const locations = uexAPI.getAUECLocationsByName(ship.name);
          
          if (locations && locations.length > 0) {
            // Formatar todos os nomes primeiro
            const locationsWithFormatted = locations.map(loc => ({
              ...loc,
              formattedTerminal: formatTerminalName(loc.terminal)
            }));
            
            // Remover duplicados baseado no nome formatado
            const uniqueLocations = [];
            const seenTerminals = new Set();
            
            locationsWithFormatted.forEach(loc => {
              const terminalKey = loc.formattedTerminal.toLowerCase().trim();
              if (!seenTerminals.has(terminalKey)) {
                seenTerminals.add(terminalKey);
                uniqueLocations.push(loc);
              }
            });
            
            console.log(`📍 ${ship.name}: ${locations.length} locations found, ${uniqueLocations.length} unique after formatting`);
            
            // Ordenar por preço (menor para maior)
            const sortedLocations = uniqueLocations.sort((a, b) => a.price - b.price);
            
            // Construir linhas da tabela
            const locationRows = sortedLocations.map((loc, index) => {
              const priceFormatted = loc.price ? loc.price.toLocaleString('en-US') : '-';
              const bgColor = index % 2 === 0 ? 'rgba(16, 32, 48, 0.4)' : 'rgba(10, 22, 34, 0.4)';
              
              return `
                <tr style="background: ${bgColor};">
                  <td style="padding: 8px; color: #d0e7f5; font-size: 11px; border-bottom: 1px solid rgba(64, 169, 255, 0.1);">
                    ${loc.formattedTerminal}
                  </td>
                  <td style="padding: 8px; color: #88c0d0; font-size: 11px; font-weight: bold; text-align: right; border-bottom: 1px solid rgba(64, 169, 255, 0.1);">
                    ${priceFormatted}
                  </td>
                </tr>
              `;
            }).join('');
            
            buyLocationsHtml = `
              <div style="background: rgba(16, 32, 48, 0.5); border-radius: 6px; padding: 12px; border-left: 3px solid #4caf50; margin-top: 12px;">
                <h4 style="margin: 0 0 10px 0; color: #4caf50; font-size: 13px; font-weight: bold; text-transform: uppercase;">
                  Buy Locations (${sortedLocations.length})
                </h4>
                <table style="width: 100%; border-collapse: collapse;">
                  <thead>
                    <tr style="background: linear-gradient(180deg, #1a4a6f 0%, #0f3552 100%);">
                      <th style="padding: 8px; color: #e0f3ff; font-size: 11px; text-align: left; border-bottom: 2px solid rgba(64, 169, 255, 0.3);">
                        Location
                      </th>
                      <th style="padding: 8px; color: #e0f3ff; font-size: 11px; text-align: right; border-bottom: 2px solid rgba(64, 169, 255, 0.3);">
                        Price [ aUEC ]
                      </th>
                    </tr>
                  </thead>
                  <tbody>
                    ${locationRows}
                  </tbody>
                </table>
              </div>
            `;
          }
        }

        // ========== RENDERERS VISUAIS DE COMPONENTES ==========
        // Tiers de tamanho (S1..S5) — a cor codifica a magnitude do equipamento
        // Badge de tamanho — cor única (azul) para todos os tamanhos; a cor vem do CSS
        const rwxSizeBadge = (raw) => {
          const n = convertSizeToNumber(raw);
          const label = /^\d+$/.test(String(n)) ? 'S' + n : String(n);
          return `<span class="rwx-exp-szb">${label}</span>`;
        };

        // Uma linha de componente (slot): multiplicador + badge de tamanho + nome/fabricante.
        // "mounts" é a quantidade real daquele componente, então vira o "N×" na frente; qty é omitido.
        const rwxCompRow = (comp) => {
          const name = comp.name || '';
          const sz = comp.size || comp.component_size;
          const count = parseInt(comp.mounts, 10) || parseInt(comp.quantity, 10) || 1;
          const manu = comp.manufacturer;
          const badge = sz ? rwxSizeBadge(sz) : `<span class="rwx-exp-szb rwx-exp-szb-none">–</span>`;
          // multiplicador sempre visível (inclusive 1×)
          const mult = `${count}×`;
          return `<div class="rwx-exp-slot"><span class="rwx-exp-mult">${mult}</span>${badge}<div class="rwx-exp-slot-main"><div class="rwx-exp-slot-name">${name}</div>${manu ? `<div class="rwx-exp-slot-manu">${manu}</div>` : ''}</div></div>`;
        };

        // Grupo de componentes (Weapons, Radar, Fuel Tanks...) com contador
        const rwxCompGroup = (title, items) => {
          if (!items || !items.length) return '';
          const rows = items.map(rwxCompRow).join('');
          return `<div class="rwx-exp-grp"><div class="rwx-exp-grp-head"><span class="rwx-exp-grp-title">${title}</span><span class="rwx-exp-grp-count">${items.length}</span></div><div class="rwx-exp-grp-rows">${rows}</div></div>`;
        };

        // Painel de categoria (Weapons / Propulsion / Avionics)
        const rwxCategoryPanel = (label, accent, groups) => {
          const inner = groups.map(([t, items]) => rwxCompGroup(t, items)).filter(Boolean).join('');
          if (!inner) return '';
          return `<section class="rwx-exp-cat" style="--rwx-accent:${accent};"><h4 class="rwx-exp-cat-head">${label}</h4>${inner}</section>`;
        };

        // ========== COMPONENTES - RSIWeapon ==========
        let weaponsHtml = '';
        if (ship.compiled && ship.compiled.RSIWeapon) {
          const w = ship.compiled.RSIWeapon;
          weaponsHtml = rwxCategoryPanel('Weapons', '#e0564b', [
            ['Weapons', w.weapons],
            ['Turrets', w.turrets],
            ['Missiles', w.missiles]
          ]);
        }

        // ========== COMPONENTES - RSIPropulsion ==========
        let propulsionHtml = '';
        if (ship.compiled && ship.compiled.RSIPropulsion) {
          const p = ship.compiled.RSIPropulsion;
          propulsionHtml = rwxCategoryPanel('Propulsion', '#40c4a0', [
            ['Fuel Intakes', p.fuel_intakes],
            ['Fuel Tanks', p.fuel_tanks],
            ['Quantum Drives', p.quantum_drives],
            ['Jump Modules', p.jump_modules],
            ['Quantum Fuel', p.quantum_fuel_tanks],
            ['Main Thrusters', p.main_thrusters],
            ['Maneuvering', p.maneuvering_thrusters]
          ]);
        }

        // ========== COMPONENTES - RSIAvionic ==========
        let avionicsHtml = '';
        if (ship.compiled && ship.compiled.RSIAvionic) {
          const a = ship.compiled.RSIAvionic;
          avionicsHtml = rwxCategoryPanel('Avionics', '#40a9ff', [
            ['Radar', a.radar],
            ['Computers', a.computers],
            ['Power Plants', a.power_plants],
            ['Coolers', a.coolers],
            ['Shield Generators', a.shield_generators]
          ]);
        }

        // ========== MEDIA GALLERY (PHOTOS + VIDEO) ==========
        function isValidImageUrl(url) {
          try {
            const u = new URL(url);
            if (!u.hostname || u.hostname.length < 4) return false;
            if (!u.pathname || u.pathname === '/') return false;
            return /\.(png|jpe?g|webp|gif)$/i.test(u.pathname);
          } catch {
            return false;
          }
        }

        let photos = [];
        let videoUrl = null;

        // Tentar buscar fotos e vídeo da UEX API
        if (uexAPI) {
          const uexData = uexAPI.getVehicleByName(ship.name);
          if (uexData) {
            // Processar fotos
            if (uexData.url_photos) {
              const rawPhotos = uexData.url_photos.split(',').map(url => url.trim()).filter(Boolean);
              
              photos = rawPhotos.map(rawUrl => {
                if (!rawUrl) return null;
                let url = rawUrl;
                url = url.replace(/["']/g, '').replace(/%22/g, '');
                url = url.replace(/\\\//g, '/');
                url = url.replace(/^\[+/, '').replace(/\]+$/, '');
                url = url.replace(/^(https?:)?\/+/i, '');
                url = url.replace(/\/{2,}/g, '/');
                url = 'https://' + url;
                if (!isValidImageUrl(url)) return null;
                return url;
              }).filter(Boolean);
            }
            
            // Processar vídeo
            if (uexData.url_video) {
              let rawVideo = uexData.url_video.trim();
              if (rawVideo) {
                rawVideo = rawVideo.replace(/["']/g, '').replace(/%22/g, '');
                rawVideo = rawVideo.replace(/\\\//g, '/');
                
                // Extrair ID do YouTube
                let youtubeId = null;
                const patterns = [
                  /(?:youtube\.com\/watch\?v=|youtu\.be\/|youtube\.com\/embed\/)([a-zA-Z0-9_-]{11})/,
                  /^([a-zA-Z0-9_-]{11})$/
                ];
                
                for (const pattern of patterns) {
                  const match = rawVideo.match(pattern);
                  if (match) {
                    youtubeId = match[1];
                    break;
                  }
                }
                
                if (youtubeId) {
                  videoUrl = `https://www.youtube.com/embed/${youtubeId}?enablejsapi=1`;
                }
              }
            }
          }
        }

        // Fallback para media do Ship Matrix
        if (photos.length === 0) {
          const mediaPhotos = ship.media?.filter(m => m.images?.source || m.source_url);
          if (mediaPhotos && mediaPhotos.length > 0) {
            photos = mediaPhotos.map(m => m.images?.source || m.source_url).filter(Boolean);
          }
        }

        // Mostrar Media Gallery se houver fotos OU vídeo
        if (photos.length > 0 || videoUrl || ship.url) { // ship.url -> a RSI pode ter fotos mesmo sem fallback
          const mediaGalleryContainer = document.createElement('div');
          Object.assign(mediaGalleryContainer.style, {
            background: 'rgba(16, 32, 48, 0.5)',
            borderRadius: '6px',
            padding: '12px',
            borderLeft: '3px solid #40a9ff',
            marginBottom: '12px',
            width: '1140px'
          });
          
          const mediaTitle = document.createElement('h4');
          Object.assign(mediaTitle.style, {
            margin: '0 0 10px 0',
            color: '#40a9ff',
            fontSize: '13px',
            fontWeight: 'bold',
            textTransform: 'uppercase'
          });
          mediaTitle.textContent = 'Media Gallery';
          
          // Tabs (abas)
          const tabsContainer = document.createElement('div');
          Object.assign(tabsContainer.style, {
            display: 'flex',
            justifyContent: 'space-between',
            alignItems: 'center',
            gap: '10px',
            marginBottom: '10px',
            borderBottom: '1px solid rgba(64, 169, 255, 0.3)',
            paddingBottom: '8px'
          });

          // Container dos botões de tabs
          const tabButtonsContainer = document.createElement('div');
          Object.assign(tabButtonsContainer.style, {
            display: 'flex',
            gap: '10px'
          });

          // Container dos links
          const linksContainer = document.createElement('div');
          Object.assign(linksContainer.style, {
            display: 'flex',
            gap: '8px',
            alignItems: 'center'
          });

          const linksLabel = document.createElement('span');
          linksLabel.textContent = 'Links: ';
          Object.assign(linksLabel.style, {
            color: '#88c0d0',
            fontSize: '12px',
            fontWeight: '500'
          });
          linksContainer.appendChild(linksLabel);

          // Buscar URLs da UEX API
          let urlStore = null;
          let urlBrochure = null;
          let urlHotsite = null;

          if (uexAPI) {
            const uexData = uexAPI.getVehicleByName(ship.name);
            if (uexData) {
              urlStore = uexData.url_store || null;
              urlBrochure = uexData.url_brochure || null;
              urlHotsite = uexData.url_hotsite || null;
            }
          }

          // Criar botões de links
          const createLinkButton = (text, url) => {
            if (!url) return null;
            
            const btn = document.createElement('a');
            btn.textContent = text;
            btn.href = url;
            btn.target = '_blank';
            btn.rel = 'noopener noreferrer';
            Object.assign(btn.style, {
              padding: '6px 12px',
              background: 'linear-gradient(135deg, #1a3a52 0%, #0f2838 100%)',
              color: '#88c0d0',
              border: '1px solid rgba(64, 169, 255, 0.3)',
              borderRadius: '4px',
              fontSize: '11px',
              fontWeight: 'bold',
              cursor: 'pointer',
              transition: 'all 0.3s',
              textDecoration: 'none',
              display: 'inline-block'
            });
            
            btn.onmouseenter = () => {
              btn.style.background = 'linear-gradient(135deg, #2a4a62 0%, #1f3848 100%)';
              btn.style.borderColor = '#40a9ff';
              btn.style.boxShadow = '0 0 8px rgba(64, 169, 255, 0.4)';
              btn.style.color = '#fff';
            };
            btn.onmouseleave = () => {
              btn.style.background = 'linear-gradient(135deg, #1a3a52 0%, #0f2838 100%)';
              btn.style.borderColor = 'rgba(64, 169, 255, 0.3)';
              btn.style.boxShadow = 'none';
              btn.style.color = '#88c0d0';
            };
            
            return btn;
          };

          const storeBtn = createLinkButton('Store', urlStore);
          const brochureBtn = createLinkButton('Brochure', urlBrochure);
          const hotsiteBtn = createLinkButton('Hotsite', urlHotsite);

          if (storeBtn) linksContainer.appendChild(storeBtn);
          if (brochureBtn) linksContainer.appendChild(brochureBtn);
          if (hotsiteBtn) linksContainer.appendChild(hotsiteBtn);

          // Ocultar container de links se não houver nenhum link
          if (!storeBtn && !brochureBtn && !hotsiteBtn) {
            linksContainer.style.display = 'none';
          }
          
          // Aba Holo Viewer: modelo 3D nativo da RSI (mesmo holoviewer da página da nave), via iframe same-origin.
          // Só aparece se a nave tiver URL de pledge.
          const holoTab = document.createElement('button');
          holoTab.textContent = 'Holo Viewer';
          Object.assign(holoTab.style, {
            padding: '8px 16px',
            background: 'rgba(16, 32, 48, 0.6)',
            color: '#88c0d0',
            border: '1px solid rgba(64, 169, 255, 0.3)',
            borderRadius: '4px',
            fontSize: '12px',
            fontWeight: 'bold',
            cursor: 'pointer',
            transition: 'all 0.3s',
            display: ship.url ? 'block' : 'none'
          });

          const photosTab = document.createElement('button');
          photosTab.textContent = `Photos (${photos.length})`;
          Object.assign(photosTab.style, {
            padding: '8px 16px',
            background: 'linear-gradient(135deg, #1a4a6f 0%, #0f3552 100%)',
            color: '#fff',
            border: '1px solid #40a9ff',
            borderRadius: '4px',
            fontSize: '12px',
            fontWeight: 'bold',
            cursor: 'pointer',
            transition: 'all 0.3s'
          });
          
          const videoTab = document.createElement('button');
          videoTab.textContent = 'Videos';
          Object.assign(videoTab.style, {
            padding: '8px 16px',
            background: 'rgba(16, 32, 48, 0.6)',
            color: '#88c0d0',
            border: '1px solid rgba(64, 169, 255, 0.3)',
            borderRadius: '4px',
            fontSize: '12px',
            fontWeight: 'bold',
            cursor: 'pointer',
            transition: 'all 0.3s',
            display: 'block'
          });
          
          // Conteúdo das abas
          // holoContent agora é só um PLACEHOLDER: reserva a altura do painel (PANEL_H) na linha;
          // o modelo 3D é mostrado pelo painel ÚNICO compartilhado (rwxHolo), que flutua sobre ele.
          const holoContent = document.createElement('div');
          holoContent.className = 'rwx-holo-content';
          holoContent.style.cssText = 'display:none;height:' + rwxHolo.PANEL_H + 'px;';

          const photosContent = document.createElement('div');
          photosContent.style.display = 'block';
          
          const videoContent = document.createElement('div');
          videoContent.style.display = 'none';
          
          // Função para alternar abas
          function switchTab(showPhotos) {
            // esconde o painel 3D compartilhado se ele estava sobre esta linha (iframe segue vivo)
            try { rwxHolo.hideIfOwner(holoContent); } catch (e) {}
            // sempre desativa a aba Holo Viewer ao alternar entre Photos/Video
            holoTab.style.background = 'rgba(16, 32, 48, 0.6)';
            holoTab.style.borderColor = 'rgba(64, 169, 255, 0.3)';
            holoTab.style.color = '#88c0d0';
            holoContent.style.display = 'none';
            if (showPhotos) {
              photosTab.style.background = 'linear-gradient(135deg, #1a4a6f 0%, #0f3552 100%)';
              photosTab.style.borderColor = '#40a9ff';
              photosTab.style.color = '#fff';
              videoTab.style.background = 'rgba(16, 32, 48, 0.6)';
              videoTab.style.borderColor = 'rgba(64, 169, 255, 0.3)';
              videoTab.style.color = '#88c0d0';
              photosContent.style.display = 'block';
              videoContent.style.display = 'none';
            } else {
              videoTab.style.background = 'linear-gradient(135deg, #1a4a6f 0%, #0f3552 100%)';
              videoTab.style.borderColor = '#40a9ff';
              videoTab.style.color = '#fff';
              photosTab.style.background = 'rgba(16, 32, 48, 0.6)';
              photosTab.style.borderColor = 'rgba(64, 169, 255, 0.3)';
              photosTab.style.color = '#88c0d0';
              photosContent.style.display = 'none';
              videoContent.style.display = 'block';
            }
          }
          
          photosTab.onclick = () => switchTab(true);
          videoTab.onclick = () => switchTab(false);

          // ===== Aba Holo Viewer: usa o painel 3D ÚNICO compartilhado (rwxHolo) =====
          // Antes cada nave criava seu próprio iframe da RSI; cada carga de página disparava o
          // anti-bot/reCAPTCHA da RSI (a 2ª nave travava). Agora delegamos ao painel ÚNICO, que
          // mantém um iframe vivo e troca de nave pela rota interna do SPA (React Router 7),
          // via clique sintético num <a> que o roteador intercepta — SEM recarregar o documento.

          function activateHoloTab() {
            holoTab.style.background = 'linear-gradient(135deg, #1a4a6f 0%, #0f3552 100%)';
            holoTab.style.borderColor = '#40a9ff';
            holoTab.style.color = '#fff';
            photosTab.style.background = 'rgba(16, 32, 48, 0.6)';
            photosTab.style.borderColor = 'rgba(64, 169, 255, 0.3)';
            photosTab.style.color = '#88c0d0';
            videoTab.style.background = 'rgba(16, 32, 48, 0.6)';
            videoTab.style.borderColor = 'rgba(64, 169, 255, 0.3)';
            videoTab.style.color = '#88c0d0';
            photosContent.style.display = 'none';
            videoContent.style.display = 'none';
            holoContent.style.display = 'block';
            // pausa o vídeo desta linha, se estiver tocando
            const vf = videoContent.querySelector('iframe');
            if (vf) { try { vf.contentWindow.postMessage('{"event":"command","func":"pauseVideo","args":""}', '*'); } catch (e) {} }
          }

          holoTab.onclick = () => {
            activateHoloTab();
            // abre/reaproveita o painel 3D ÚNICO sobre esta linha (navega pela rota interna do SPA);
            // deactivate = volta esta linha para a aba Photos quando outra nave assume o painel.
            rwxHolo.open(ship, holoContent, () => switchTab(true));
          };

          // ========== PHOTOS CONTENT (fonte: página oficial da RSI, com lightbox) ==========
          rwxBuildPhotoGallery(photosContent, photos, ship.url, (n) => { photosTab.textContent = `Photos (${n})`; }, ship.name);

          // ========== VIDEOS CONTENT (galeria de vídeos do canal oficial da CIG @RobertsSpaceInd) ==========
          // Carregada sob demanda no 1º clique da aba (busca via background p/ driblar o CORS do YouTube).
          let videoBuilt = false, videoIframe = null, videoList = [], videoSel = -1, videoYtMsg = null;
          const _rwxVideoDates = {};                           // cache: id do vídeo -> data ISO (ou null)
          let _vPlayerWrap = null, _vCap = null, _vDate = null, _vStrip = null; // elementos da galeria
          const _rwxVidEsc = s => String(s).replace(/[<>&]/g, c => ({ '<': '&lt;', '>': '&gt;', '&': '&amp;' }[c]));
          const pauseAllOtherVideos = (cur) => { allVideoIframes.forEach(f => { if (f !== cur) { try { f.contentWindow.postMessage('{"event":"command","func":"pauseVideo","args":""}', '*'); } catch (e) { } } }); };

          // formata a data ISO de publicação -> "Jun 28, 2018" (en-US); vazio se inválida
          const _rwxPubDate = (iso) => { if (!iso) return ''; const d = new Date(iso); return isNaN(d) ? '' : d.toLocaleDateString('en-US', { year: 'numeric', month: 'short', day: 'numeric' }); };
          // alinha o topo do vídeo logo abaixo do cabeçalho fixo da tabela (enquadra a área do vídeo)
          function frameVideoTop(wrapEl) {
            const sc = document.getElementById('rwx-scrollable-table');
            if (!sc || !wrapEl) return;
            const thead = sc.querySelector('thead');
            const headH = thead ? thead.getBoundingClientRect().height : 0;
            const delta = wrapEl.getBoundingClientRect().top - sc.getBoundingClientRect().top - headH - 8; // 8px de respiro
            try { sc.scrollBy({ top: delta, behavior: 'smooth' }); } catch (e) { sc.scrollTop += delta; }
          }
          const rwxVideoMsg = (html) => { videoContent.innerHTML = `<div style="padding:26px 12px;text-align:center;color:#6b8da6;font-size:12px;line-height:1.6;">${html}</div>`; };

          // (re)cria o iframe do player dentro do playerWrap, com os eventos da IFrame API do YouTube
          function _rwxBuildPlayer(embedSrc) {
            if (videoYtMsg) { window.removeEventListener('message', videoYtMsg); videoYtMsg = null; }
            _vPlayerWrap.innerHTML = '';
            const iframe = document.createElement('iframe');
            iframe.src = embedSrc + (embedSrc.indexOf('?') === -1 ? '?' : '&') + 'enablejsapi=1&origin=' + encodeURIComponent(location.origin) + '&widgetid=1';
            iframe.setAttribute('frameborder', '0');
            iframe.setAttribute('allowfullscreen', 'true');
            iframe.setAttribute('allow', 'accelerometer; autoplay; clipboard-write; encrypted-media; gyroscope; picture-in-picture');
            iframe.setAttribute('id', `video-iframe-${ship.name.replace(/\s/g, '-')}`);
            Object.assign(iframe.style, { position: 'absolute', top: '0', left: '0', width: '100%', height: '100%' });
            _vPlayerWrap.appendChild(iframe);
            videoIframe = iframe; allVideoIframes.push(iframe);
            videoYtMsg = (e) => {
              if (e.source !== iframe.contentWindow) return;
              let d = e.data; if (typeof d === 'string') { try { d = JSON.parse(d); } catch (_) { return; } }
              if (!d) return;
              let state = null;
              if (d.event === 'onStateChange') state = d.info;
              else if (d.event === 'infoDelivery' && d.info && typeof d.info.playerState === 'number') state = d.info.playerState;
              if (state === 1) frameVideoTop(_vPlayerWrap); // 1 = PLAYING -> enquadra o topo do vídeo
            };
            window.addEventListener('message', videoYtMsg);
            const subscribe = () => { try { iframe.contentWindow.postMessage(JSON.stringify({ event: 'listening', id: iframe.id, channel: 'widget' }), '*'); } catch (e) { } };
            iframe.addEventListener('load', () => { subscribe(); setTimeout(subscribe, 500); setTimeout(subscribe, 1500); });
          }

          // seleciona (toca pausado) o vídeo i da lista: troca o player, legenda, data e destaque
          async function _rwxSelectVideo(i) {
            if (i < 0 || i >= videoList.length) return;
            videoSel = i; const v = videoList[i];
            _rwxBuildPlayer(v.uex ? v.uex : `https://www.youtube-nocookie.com/embed/${v.id}`);
            pauseAllOtherVideos(videoIframe);
            const watch = v.id ? `https://www.youtube.com/watch?v=${v.id}` : null;
            _vCap.innerHTML = `<span style="overflow:hidden;text-overflow:ellipsis;white-space:nowrap;">${_rwxVidEsc(v.title || ship.name)}</span>` +
              (watch ? `<a href="${watch}" target="_blank" rel="noopener" style="flex-shrink:0;color:#40a9ff;text-decoration:none;">Open on YouTube ▸</a>` : '');
            if (_vStrip) Array.from(_vStrip.children).forEach((c, idx) => { c.style.borderColor = (idx === i) ? '#40a9ff' : 'rgba(64,169,255,.25)'; c.style.opacity = (idx === i) ? '1' : '.7'; });
            // data de publicação (cache + busca sob demanda)
            _vDate.textContent = '';
            if (v.id) {
              if (_rwxVideoDates[v.id] === undefined) { try { _rwxVideoDates[v.id] = await rwxFetchYtDate(v.id); } catch (e) { _rwxVideoDates[v.id] = null; } }
              if (videoSel === i) { const pub = _rwxPubDate(_rwxVideoDates[v.id]); _vDate.textContent = pub ? ('Published: ' + pub) : ''; }
            }
          }

          // monta a estrutura da galeria: player + legenda + data + faixa de miniaturas
          function _rwxBuildGallery() {
            videoContent.innerHTML = '';
            _vPlayerWrap = document.createElement('div');
            Object.assign(_vPlayerWrap.style, { position: 'relative', width: '100%', paddingBottom: '56.25%', height: '0', overflow: 'hidden', borderRadius: '4px', border: '1px solid rgba(64, 169, 255, 0.2)' });
            videoContent.appendChild(_vPlayerWrap);
            _vCap = document.createElement('div');
            _vCap.style.cssText = 'margin-top:8px;font-size:12px;color:#9fc4dd;display:flex;align-items:center;justify-content:space-between;gap:10px;';
            videoContent.appendChild(_vCap);
            _vDate = document.createElement('div');
            _vDate.style.cssText = 'margin-top:3px;font-size:11px;color:#6b8da6;';
            videoContent.appendChild(_vDate);
            // faixa de miniaturas (só quando há mais de um vídeo do YouTube)
            if (videoList.filter(v => v.id).length > 1) {
              _vStrip = document.createElement('div');
              _vStrip.style.cssText = 'display:flex;gap:8px;overflow-x:auto;padding:12px 2px 2px;margin-top:4px;';
              videoList.forEach((v, idx) => {
                const th = document.createElement('div');
                th.title = v.title || '';
                th.style.cssText = 'position:relative;flex:0 0 auto;width:120px;height:68px;border-radius:4px;border:2px solid rgba(64,169,255,.25);overflow:hidden;cursor:pointer;background:#0a1623;opacity:.7;transition:all .2s;';
                if (v.id) { const img = document.createElement('img'); img.src = `https://i.ytimg.com/vi/${v.id}/mqdefault.jpg`; img.loading = 'lazy'; Object.assign(img.style, { width: '100%', height: '100%', objectFit: 'cover', display: 'block' }); th.appendChild(img); }
                th.onmouseenter = () => { if (idx !== videoSel) th.style.opacity = '1'; };
                th.onmouseleave = () => { if (idx !== videoSel) th.style.opacity = '.7'; };
                th.onclick = () => _rwxSelectVideo(idx);
                _vStrip.appendChild(th);
              });
              _vStrip.style.cursor = 'grab';
              rwxEnableDragScroll(_vStrip); // segurar e arrastar rola as miniaturas na horizontal
              videoContent.appendChild(_vStrip);
            } else { _vStrip = null; }
          }

          async function lazyLoadVideo() {
            // ao voltar p/ a aba (já construída): NÃO dá play — inicia sempre pausado
            if (videoBuilt) { if (videoIframe) { try { videoIframe.contentWindow.postMessage('{"event":"command","func":"pauseVideo","args":""}', '*'); } catch (e) { } } return; }
            videoBuilt = true;
            rwxVideoMsg('Loading videos…');
            const chanSearch = 'https://www.youtube.com/@RobertsSpaceInd/search?query=' + encodeURIComponent(ship.name);
            let list = [];
            try { list = await rwxFetchYtVideos(ship.name) || []; } catch (e) { list = []; }
            if (!list.length && videoUrl) list = [{ id: null, uex: videoUrl, title: ship.name }]; // fallback: vídeo do UEX
            if (!list.length) { rwxVideoMsg(`No official video found for <b style="color:#9fc4dd;">${_rwxVidEsc(ship.name)}</b>.<br><a href="${chanSearch}" target="_blank" rel="noopener" style="color:#40a9ff;text-decoration:none;">Search on CIG's YouTube ▸</a>`); return; }
            videoList = list;
            _rwxBuildGallery();
            _rwxSelectVideo(0);
          }

          // play/pause ao alternar entre abas (o vídeo nunca toca sozinho ao voltar)
          photosTab.onclick = () => { switchTab(true); if (videoIframe) { try { videoIframe.contentWindow.postMessage('{"event":"command","func":"pauseVideo","args":""}', '*'); } catch (e) { } } };
          videoTab.onclick = () => { switchTab(false); pauseAllOtherVideos(videoIframe); lazyLoadVideo(); };
          
          // Montar estrutura
          mediaGalleryContainer.appendChild(mediaTitle);
          tabButtonsContainer.appendChild(photosTab);
          tabButtonsContainer.appendChild(videoTab);
          tabButtonsContainer.appendChild(holoTab);
          tabsContainer.appendChild(tabButtonsContainer);
          tabsContainer.appendChild(linksContainer);
          mediaGalleryContainer.appendChild(tabsContainer);
          mediaGalleryContainer.appendChild(holoContent);
          mediaGalleryContainer.appendChild(photosContent);
          mediaGalleryContainer.appendChild(videoContent);
          
          detailsContainer.appendChild(mediaGalleryContainer);
        }

        // ========== DESCRIÇÃO (acima dos componentes) ==========
        if (descriptionHtml) {
          const descriptionContainer = document.createElement('div');
          descriptionContainer.innerHTML = descriptionHtml;
          detailsContainer.appendChild(descriptionContainer);
        }

        // ========== SPECS + COMPONENTS (lado a lado: specs à esquerda, tabela à direita) ==========
        const specsCompRow = document.createElement('div');
        Object.assign(specsCompRow.style, { display: 'flex', gap: '15px', marginBottom: '12px', alignItems: 'flex-start' });
        specsGrid.style.margin = '0';
        specsCompRow.appendChild(specsGrid);              // especificações à esquerda (260px fixo)
        detailsContainer.appendChild(specsCompRow);

        if (uexAPI && typeof uexAPI.getComponentsByName === 'function') {
          // escapa texto dinâmico vindo da API
          const esc = (s) => String(s == null ? '' : s).replace(/[&<>"]/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));

          const compContainer = document.createElement('div');
          Object.assign(compContainer.style, {
            flex: '1', minWidth: '0',
            background: 'rgba(16, 32, 48, 0.5)', borderRadius: '6px', padding: '12px',
            borderLeft: '3px solid #40a9ff'
          });
          const compTitle = document.createElement('h4');
          Object.assign(compTitle.style, {
            margin: '0 0 10px 0', color: '#40a9ff', fontSize: '13px', fontWeight: 'bold', textTransform: 'uppercase'
          });
          compTitle.textContent = 'Components';
          const compBody = document.createElement('div');
          compBody.style.cssText = 'color:#88c0d0;font-size:12px;font-family:Electrolize,Arial,sans-serif;';
          compBody.textContent = 'Loading components…';
          compContainer.appendChild(compTitle);
          compContainer.appendChild(compBody);
          specsCompRow.appendChild(compContainer);         // tabela de componentes à direita

          // carrega e renderiza de forma assíncrona (não bloqueia o resto da expansão)
          (async () => {
            let data = null;
            try { data = await uexAPI.getComponentsByName(ship.name); } catch (e) { console.warn('Components fetch falhou:', e); }
            // fallback: naves em conceito não têm loadout na API -> hardpoints da wiki starcitizen.tools
            if (!data || !Array.isArray(data.hardpoints) || !data.hardpoints.length) {
              try { data = await rwxFetchWikiComponents(ship.name); } catch (e) { console.warn('Wiki components fallback falhou:', e); }
            }
            if (!data || !Array.isArray(data.hardpoints) || !data.hardpoints.length) {
              compBody.textContent = 'No component data available for this ship.';
              return;
            }
            // categorias relevantes [chave da API, rótulo exibido], na ordem desejada
            const ORDER = [
              ['Weapons', 'Weapons'], ['Missiles', 'Missiles'], ['Shields', 'Shields'],
              ['Power Plants', 'Power Plants'], ['Coolers', 'Coolers'], ['Quantum Drive', 'Quantum Drive'],
              ['Radar', 'Radar'], ['Thrusters', 'Thrusters'], ['Counter Measures', 'Counter Measures'], ['Fuel', 'Fuel']
            ];
            const groups = {};
            data.hardpoints.forEach(h => { (groups[h.category] = groups[h.category] || []).push(h); });
            const fmtSize = s => (s !== '' && s != null) ? ('S' + s) : '-';

            // nome de exibição: cai no tipo do componente quando o jogo não dá nome próprio
            const dispName = (h) => {
              const nm = (h.item && !/placeholder/i.test(h.item)) ? h.item : (h.type || '—');
              return nm.replace(/Manneuver/gi, 'Maneuver'); // corrige o typo do jogo
            };

            // agrega itens idênticos por categoria (ex.: 10× mesma manobra -> ×10) e monta as linhas
            const rows = [];
            ORDER.forEach(([cat, label]) => {
              const items = groups[cat];
              if (!items || !items.length) return;
              const agg = new Map();
              items.forEach(h => {
                const key = dispName(h) + '|' + h.size + '|' + (h.manufacturer || '') + '|' + (h.grade || '');
                if (agg.has(key)) agg.get(key).count++;
                else agg.set(key, Object.assign({}, h, { count: 1, _name: dispName(h) }));
              });
              [...agg.values()].forEach(h => rows.push({
                cat: label,
                size: fmtSize(h.size),
                name: h._name,
                mfr: (h.manufacturer && h.manufacturer !== 'Unknown') ? h.manufacturer : '',
                grade: (h.grade !== '' && h.grade != null) ? h.grade : '',
                qty: h.count
              }));
            });

            if (!rows.length) { compBody.innerHTML = 'No equipped components found.'; return; }

            // tabela de 6 colunas (preenche a largura; a categoria aparece só na 1ª linha do grupo)
            const th = (t, align) => `<th style="text-align:${align};padding:5px 10px;border-bottom:1px solid rgba(64,169,255,.3);font-weight:bold;">${t}</th>`;
            let html = `<table style="width:100%;border-collapse:collapse;font-size:11px;font-family:Electrolize,Arial,sans-serif;">
              <thead><tr style="color:#40a9ff;text-transform:uppercase;font-size:10px;letter-spacing:.5px;">
                ${th('Category', 'left')}${th('Size', 'center')}${th('Component', 'left')}${th('Manufacturer', 'left')}${th('Grade', 'center')}${th('Qty', 'center')}
              </tr></thead><tbody>`;
            rows.forEach((r, i) => {
              const newGroup = (i === 0 || rows[i - 1].cat !== r.cat);
              const bg = (i % 2) ? 'rgba(16,32,48,0.35)' : 'transparent';
              const tb = (newGroup && i > 0) ? 'border-top:1px solid rgba(64,169,255,.15);' : '';
              const qtyColor = r.qty > 1 ? '#2ec16b' : '#6a8aa0';
              html += `<tr style="background:${bg};">
                <td style="padding:4px 10px;color:#40a9ff;font-weight:bold;white-space:nowrap;${tb}">${esc(newGroup ? r.cat : '')}</td>
                <td style="padding:4px 10px;text-align:center;color:#40a9ff;font-weight:bold;${tb}">${esc(r.size)}</td>
                <td style="padding:4px 10px;color:#cfe8f5;${tb}">${esc(r.name)}</td>
                <td style="padding:4px 10px;color:#88a4b8;${tb}">${esc(r.mfr)}</td>
                <td style="padding:4px 10px;text-align:center;color:#88a4b8;${tb}">${esc(r.grade)}</td>
                <td style="padding:4px 10px;text-align:center;color:${qtyColor};font-weight:${r.qty > 1 ? 'bold' : 'normal'};${tb}">×${r.qty}</td>
              </tr>`;
            });
            html += `</tbody></table>`;
            if (data.wiki) {
              // dados de nave em conceito: hardpoints previstos da wiki starcitizen.tools (sem loadout no jogo ainda)
              html += `<div style="color:#5a7a90;font-size:10px;margin-top:6px;">Concept hardpoints · Source: <a href="https://starcitizen.tools" target="_blank" rel="noopener" style="color:#5a7a90;text-decoration:none;border-bottom:1px dotted rgba(90,122,144,.6);">starcitizen.tools</a></div>`;
            } else if (data.version) {
              html += `<div style="color:#5a7a90;font-size:10px;margin-top:6px;">Game data: ${esc(data.version)} · Source: <a href="https://star-citizen.wiki" target="_blank" rel="noopener" style="color:#5a7a90;text-decoration:none;border-bottom:1px dotted rgba(90,122,144,.6);">Star Citizen Wiki</a></div>`;
            }
            compBody.innerHTML = html;
          })();
        }

        // ========== BUY LOCATIONS (se existir) ==========
        if (buyLocationsHtml) {
          const buyLocationsContainer = document.createElement('div');
          buyLocationsContainer.innerHTML = buyLocationsHtml;
          detailsContainer.appendChild(buyLocationsContainer);
        }

        // ========== HISTÓRICO DE CCU (gráfico de janelas + alerta) ==========
        rwxBuildCcuSection(detailsContainer, ship.name);

        // ========== LOANERS ==========
        const loaners = getLoanersForShip(ship.name);

        if (loaners.length > 0) {
          const loanersContainer = document.createElement('div');
          Object.assign(loanersContainer.style, {
            background: 'rgba(16, 32, 48, 0.5)',
            borderRadius: '6px',
            padding: '12px',
            borderLeft: '3px solid #ffa726',
            marginTop: '12px'
          });
          
          const loanersTitle = document.createElement('h4');
          Object.assign(loanersTitle.style, {
            margin: '0 0 10px 0',
            color: '#ffa726',
            fontSize: '13px',
            fontWeight: 'bold',
            textTransform: 'uppercase'
          });
          loanersTitle.textContent = `Loaners (${loaners.length})`;
          
          const loanersGrid = document.createElement('div');
          Object.assign(loanersGrid.style, {
            display: 'grid',
            gridTemplateColumns: 'repeat(auto-fill, minmax(150px, 1fr))',
            gap: '8px'
          });
          
          loaners.forEach(loaner => {
            const loanerItem = document.createElement('div');
            Object.assign(loanerItem.style, {
              padding: '8px 12px',
              background: 'rgba(255, 167, 38, 0.1)',
              border: '1px solid rgba(255, 167, 38, 0.3)',
              borderRadius: '4px',
              fontSize: '11px',
              fontWeight: '500',
              color: '#ffd699',
              textAlign: 'center',
              transition: 'all 0.3s',
              cursor: 'default'
            });
            loanerItem.textContent = loaner;
            
            loanerItem.onmouseenter = () => {
              loanerItem.style.background = 'rgba(255, 167, 38, 0.2)';
              loanerItem.style.borderColor = '#ffa726';
              loanerItem.style.transform = 'translateY(-2px)';
              loanerItem.style.boxShadow = '0 4px 8px rgba(255, 167, 38, 0.3)';
            };
            loanerItem.onmouseleave = () => {
              loanerItem.style.background = 'rgba(255, 167, 38, 0.1)';
              loanerItem.style.borderColor = 'rgba(255, 167, 38, 0.3)';
              loanerItem.style.transform = 'translateY(0)';
              loanerItem.style.boxShadow = 'none';
            };
            
            loanersGrid.appendChild(loanerItem);
          });
          
          loanersContainer.appendChild(loanersTitle);
          loanersContainer.appendChild(loanersGrid);
          detailsContainer.appendChild(loanersContainer);
        }

        // Development (wiki starcitizen.tools): intro + timeline INVERTIDA (mais recente no topo),
        // sem as referências numeradas mas mantendo os links do texto.
        const devContainer = document.createElement('div');
        Object.assign(devContainer.style, { background: 'rgba(16, 32, 48, 0.5)', borderRadius: '6px', padding: '12px', borderLeft: '3px solid #40a9ff', marginTop: '12px', display: 'none' });
        detailsContainer.appendChild(devContainer);
        rwxFetchWikiDevelopment(ship.name).then(dev => {
          if (!dev || (!dev.intro && !dev.timeline.length && !dev.credits.length)) return;
          devContainer.innerHTML = '';
          const h = document.createElement('h4');
          h.textContent = 'Development';
          h.style.cssText = 'margin:0 0 10px 0;color:#40a9ff;font-size:13px;font-weight:bold;text-transform:uppercase;';
          devContainer.appendChild(h);
          if (dev.intro) { const p = document.createElement('p'); p.innerHTML = dev.intro; p.style.cssText = 'margin:0 0 12px 0;color:#c3d8e8;font-size:12px;line-height:1.55;'; devContainer.appendChild(p); }
          // painel Timeline (invertido: mais recente no topo)
          const fmtDate = (d) => { let m = d.match(/^(\d{4})-(\d{2})-(\d{2})/); if (m) return m[3] + '/' + m[2] + '/' + m[1]; m = d.match(/^(\d{4})-(\d{2})/); if (m) return m[2] + '/' + m[1]; return d; };
          const tlPanel = document.createElement('div');
          if (dev.timeline.length) {
            tlPanel.innerHTML = '<div style="border-left:2px solid rgba(64,169,255,.25);padding-left:16px;margin-left:5px;">' +
              dev.timeline.slice().reverse().map(ev =>
                '<div style="position:relative;padding-bottom:12px;">' +
                '<span style="position:absolute;left:-21px;top:4px;width:8px;height:8px;border-radius:50%;background:#40a9ff;border:2px solid #0a1623;box-sizing:border-box;"></span>' +
                `<div style="color:#cfe4f2;font-size:12px;font-weight:bold;">${fmtDate(ev.date)}</div>` +
                `<div style="color:#9fc4dd;font-size:12px;line-height:1.5;margin-top:2px;">${ev.html}</div></div>`
              ).join('') + '</div>';
          }
          // painel Credits (Papel / Contribuidores)
          const crPanel = document.createElement('div'); crPanel.style.display = 'none';
          if (dev.credits.length) {
            crPanel.innerHTML = dev.credits.map(c =>
              '<div style="margin-bottom:8px;">' +
              `<div style="color:#cfe4f2;font-size:12px;font-weight:bold;">${c.role}</div>` +
              `<div style="color:#9fc4dd;font-size:12px;line-height:1.5;margin-top:1px;">${c.html}</div></div>`
            ).join('');
          }
          // abas Timeline/Credits — só quando há as duas (como na wiki)
          if (dev.timeline.length && dev.credits.length) {
            const bar = document.createElement('div');
            bar.style.cssText = 'display:flex;gap:4px;border-bottom:1px solid rgba(64,169,255,.2);margin-bottom:10px;';
            const mkTab = (label, active) => { const b = document.createElement('button'); b.textContent = label; b.style.cssText = `background:none;border:none;border-bottom:2px solid ${active ? '#40a9ff' : 'transparent'};color:${active ? '#40a9ff' : '#88c0d0'};font:600 12px Electrolize,Arial,sans-serif;padding:6px 10px;cursor:pointer;margin-bottom:-1px;`; return b; };
            const tTab = mkTab('Timeline', true), cTab = mkTab('Credits', false);
            const sel = (t) => {
              tlPanel.style.display = t ? 'block' : 'none'; crPanel.style.display = t ? 'none' : 'block';
              tTab.style.color = t ? '#40a9ff' : '#88c0d0'; tTab.style.borderBottomColor = t ? '#40a9ff' : 'transparent';
              cTab.style.color = t ? '#88c0d0' : '#40a9ff'; cTab.style.borderBottomColor = t ? 'transparent' : '#40a9ff';
            };
            tTab.onclick = () => sel(true); cTab.onclick = () => sel(false);
            bar.appendChild(tTab); bar.appendChild(cTab); devContainer.appendChild(bar);
          } else if (!dev.timeline.length && dev.credits.length) {
            crPanel.style.display = 'block'; // só credits
          }
          devContainer.appendChild(tlPanel); devContainer.appendChild(crPanel);
          // fonte ao final
          const src = document.createElement('div');
          src.style.cssText = 'margin-top:10px;color:#5a7a90;font-size:10px;';
          const pageUrl = 'https://starcitizen.tools/' + encodeURI((dev.page || ship.name || '').replace(/ /g, '_'));
          src.innerHTML = `Source: <a href="${pageUrl}" target="_blank" rel="noopener" style="color:#5a7a90;text-decoration:none;border-bottom:1px dotted rgba(90,122,144,.6);">starcitizen.tools</a>`;
          devContainer.appendChild(src);
          devContainer.style.display = 'block';
        }).catch(() => {});

        // (specs + componentes agora são montados lado a lado na seção "SPECS + COMPONENTS" acima)

        detailsCell.appendChild(detailsContainer);
        detailsRow.appendChild(detailsCell);

        return detailsRow;
      }

      // estilo do botão "Go" via CSS :hover (evita event handlers inline, que violam a CSP rígida da RSI)
      if (!document.getElementById('rwx-go-styles')) {
        const goStyle = document.createElement('style');
        goStyle.id = 'rwx-go-styles';
        goStyle.textContent = `
          .rwx-go-btn:hover{ background:linear-gradient(135deg, #2a5a7f 0%, #1f4562 100%) !important; box-shadow:0 0 8px rgba(64, 169, 255, 0.4) !important; }
        `;
        document.head.appendChild(goStyle);
      }

      shipsToRender.forEach((ship, index) => {
        const tr = document.createElement('tr');
        // cor base translúcida p/ as células roláveis; versão opaca vai em --row-bg (colunas fixas)
        const OPAQUE_BG = { 'rgba(16, 32, 48, 0.3)': '#0c1929', 'rgba(10, 22, 34, 0.5)': '#0a1623', 'rgba(64, 169, 255, 0.15)': '#16314c', 'rgba(64, 169, 255, 0.2)': '#1a3a58' };
        const setTrBg = (c) => { tr.style.background = c; tr.style.setProperty('--row-bg', OPAQUE_BG[c] || c); };
        const baseBg = index % 2 === 0 ? 'rgba(16, 32, 48, 0.3)' : 'rgba(10, 22, 34, 0.5)';
        Object.assign(tr.style, {
          borderBottom: '1px solid rgba(64, 169, 255, 0.15)',
          transition: 'all 0.2s',
          height: '40px'
        });
        setTrBg(baseBg);

        tr.onmouseenter = () => {
          if (!tr.classList.contains('expanded')) {
            setTrBg('rgba(64, 169, 255, 0.15)');
            tr.style.borderColor = 'rgba(64, 169, 255, 0.4)';
          }
        };
        tr.onmouseleave = () => {
          if (!tr.classList.contains('expanded')) {
            setTrBg(baseBg);
            tr.style.borderColor = 'rgba(64, 169, 255, 0.15)';
          }
        };

        tr.style.cursor = 'pointer';
        tr.onclick = (e) => {
          // Evitar expandir quando clicar no link "Go"
          if (e.target.tagName === 'A' || e.target.closest('a')) {
            return;
          }

          const existingDetails = tr.nextElementSibling;
          
          if (existingDetails && existingDetails.classList.contains('details-row')) {

            // Remover iframes de vídeo do array global antes de remover a linha
            const videoIframesInDetails = existingDetails.querySelectorAll('iframe');
            videoIframesInDetails.forEach(videoIframe => {
              const index = allVideoIframes.indexOf(videoIframe);
              if (index > -1) {
                allVideoIframes.splice(index, 1);
                console.log(`🗑️ Video iframe removed from tracking (${allVideoIframes.length} remaining)`);
              }
            });

            // Recolher — solta o painel 3D compartilhado se ele estava sobre esta linha.
            // O iframe único segue VIVO (não recarrega), então reabrir depois é instantâneo.
            try { rwxHolo.parkIfIn(existingDetails); } catch (e) {}
            existingDetails.remove();
            tr.classList.remove('expanded');
            setTrBg(baseBg);
            tr.style.borderColor = 'rgba(64, 169, 255, 0.15)';
            try { rwxHolo.reposition(); } catch (e) {} // realinha o painel se a linha dona se moveu
            // se houve atualização de preços adiada e nenhuma nave segue expandida, re-renderiza agora
            if (rwxPendingPriceRerender && !document.querySelector('.details-row')) {
              rwxPendingPriceRerender = false;
              if (activeApplyFilters) activeApplyFilters();
            }
          } else {
            // Expandir
            const detailsRow = createDetailsRow(ship, index);
            tr.after(detailsRow);
            tr.classList.add('expanded');
            setTrBg('rgba(64, 169, 255, 0.2)');
            tr.style.borderColor = 'rgba(64, 169, 255, 0.5)';
            try { rwxHolo.reposition(); } catch (e) {} // outra linha expandiu → realinha o painel
          }
        };

        const imgUrl = ship.media?.[0]?.images?.store_small || '';

        // Buscar preço aUEC
        const auecPrice = auecPricesData?.[ship.name];

        // Buscar preços (SC Wiki ao vivo; preenche com o prices.json do GitHub quando faltar)
        const _ghPrice = _rwxPriceFor(ship.name);
        let msrpPrice = pricesData?.[ship.name]?.msrp;
        if (msrpPrice == null && _ghPrice && _ghPrice.msrp != null) msrpPrice = _ghPrice.msrp;

        // Validar preço aUEC - não mostrar se USD*1000 > aUEC
        let auecFormatted = '-';
        let auecPriceValid = false;
        if (auecPrice && msrpPrice) {
          const usdInCents = msrpPrice;
          const usdValue = usdInCents / 100;
          if (usdValue * 1000 <= auecPrice) {
            auecFormatted = auecPrice.toLocaleString('en-US');
            auecPriceValid = true;
          }
        } else if (auecPrice) {
          auecFormatted = auecPrice.toLocaleString('en-US');
          auecPriceValid = true;
        }

        const standardPrice = pricesData?.[ship.name]?.standard;
        let warbondPrice = pricesData?.[ship.name]?.warbond;
        if (warbondPrice == null && _ghPrice && _ghPrice.warbond != null) warbondPrice = _ghPrice.warbond;
        const warbondAvailable = pricesData?.[ship.name]?.warbondAvailable === true;
        // classe piscante (verde #00ff0a) quando o Warbond está disponível agora
        const wbLiveClass = warbondAvailable ? ' class="rwx-wb-live"' : '';

        const selectedCurrency = currencySelect.value;
        const msrpFormatted = msrpPrice ? formatPrice(msrpPrice, selectedCurrency) : '-';
        const standardFormatted = standardPrice ? formatPrice(standardPrice, selectedCurrency) : '-';
        const warbondFormatted = warbondPrice ? formatPrice(warbondPrice, selectedCurrency) : '-';

        // Calcular economia (Savings) - MSRP vs Warbond
        let savingsFormatted = '-';
        if (msrpPrice && warbondPrice && msrpPrice > warbondPrice) {
          const savings = msrpPrice - warbondPrice;
          savingsFormatted = formatPrice(savings, selectedCurrency);
        }

        // Status badge color
        let statusColor = '#40a9ff';
        if (ship.production_status === 'flight-ready') statusColor = '#4caf50';
        else if (ship.production_status === 'in-concept') statusColor = '#607d8b';
        else if (ship.production_status === 'in-production') statusColor = '#ff9800';

        const isFavorite = favoriteShips.has(ship.name);

        // células geradas a partir das colunas visíveis (ver COLUMN_DEFS)
        const rowCtx = { imgUrl, auecFormatted, msrpFormatted, warbondFormatted, savingsFormatted, statusColor, isFavorite, warbondAvailable };
        tr._ship = ship; tr._ctx = rowCtx;          // guardados p/ recompor colunas sem recolher a nave
        tr.innerHTML = buildRowCells(ship, rowCtx);

        tbodyElement.appendChild(tr);

        wireFavStar(tr); // clique/hover da estrela de favorito
      });
    }

    const initialSorted = sortShips(ships, currentSort.column, currentSort.ascending);
    renderShipsTable(initialSorted, tbody);

    table.appendChild(tbody);
    tableContainer.appendChild(table);
    content.appendChild(tableContainer);

    const applyFilters = () => {
      // re-render reconstrói as linhas → solta o painel 3D (sua linha dona vai sumir); o iframe segue vivo
      try { rwxHolo.park(); } catch (e) {}
      // termos separados por vírgula: casa a nave que corresponder a QUALQUER um deles
      const searchTerms = searchInput.value.toLowerCase().split(',').map(t => t.trim()).filter(Boolean);
      const manufacturerFilter = manufacturerSelect.value;
      const typeFilter = typeSelect.value;
      const statusFilter = statusSelect.value;

      const filtered = allShips.filter(ship => {
        const matchSearch = searchTerms.length === 0 || searchTerms.some(term =>
          ship.name.toLowerCase().includes(term) ||
          ship.manufacturer?.name.toLowerCase().includes(term) ||
          ship.type?.toLowerCase().includes(term) ||
          ship.focus?.toLowerCase().includes(term));
        const matchManufacturer = !manufacturerFilter || ship.manufacturer?.name === manufacturerFilter;
        const matchType = !typeFilter || ship.type === typeFilter;
        const matchStatus = !statusFilter || ship.production_status === statusFilter;
        const matchFavorite = !showOnlyFavorites || favoriteShips.has(ship.name);
        // filtro WB: somente naves com Warbond disponível no momento
        const matchWarbond = !showOnlyWarbond || pricesData?.[ship.name]?.warbondAvailable === true;
        return matchSearch && matchManufacturer && matchType && matchStatus && matchFavorite && matchWarbond;
      });

      stats.innerHTML = `<p style="color:#88c0d0; margin:0; font-weight:500;"><b style="color:#40a9ff;">${filtered.length}</b> ships found</p>`;

      const sorted = sortShips(filtered, currentSort.column, currentSort.ascending);
      renderShipsTable(sorted, tbody);
    };

    // hook para o atualizador periódico re-renderizar a tabela aberta
    activeApplyFilters = applyFilters;

    // hook externo (notificações): limpa filtros que esconderiam a(s) nave(s) e busca por elas
    activeFocusFilter = (searchValue) => {
      manufacturerSelect.value = '';
      typeSelect.value = '';
      statusSelect.value = '';
      manufacturerSelect._syncBox?.(); typeSelect._syncBox?.(); statusSelect._syncBox?.(); // rótulos custom
      if (showOnlyWarbond) { showOnlyWarbond = false; wbBtnOff(); wbBtn.style.boxShadow = 'none'; }
      if (showOnlyFavorites) {
        showOnlyFavorites = false;
        updateFavToggle();
      }
      searchInput.value = searchValue;
      saveSettings();
      applyFilters();
    };

    clearBtn.onclick = () => {
      searchInput.value = '';
      manufacturerSelect.value = '';
      typeSelect.value = '';
      statusSelect.value = '';
      manufacturerSelect._syncBox?.(); typeSelect._syncBox?.(); statusSelect._syncBox?.(); // atualiza os rótulos custom
      saveSettings();
      applyFilters();
    };

    searchInput.addEventListener('input', () => {
      applyFilters();
      saveSettings();
      histSuppressed = false;   // digitar reabre o histórico (mesmo após rolar a tabela)
      renderHist(); // atualiza/filtra as sugestões do histórico enquanto digita
    });
    manufacturerSelect.addEventListener('change', () => {
      applyFilters();
      saveSettings();
    });
    typeSelect.addEventListener('change', () => {
      applyFilters();
      saveSettings();
    });
    statusSelect.addEventListener('change', () => {
      applyFilters();
      saveSettings();
    });
    wbBtn.onclick = () => {
      showOnlyWarbond = !showOnlyWarbond;
      if (showOnlyWarbond) wbBtnOn(); else { wbBtnOff(); wbBtn.style.boxShadow = 'none'; }
      saveSettings();
      applyFilters();
    };

    currencySelect.addEventListener('change', () => {
      // Atualizar header da coluna de preço
      const priceHeader = document.querySelector('#price-header');
      if (priceHeader) {
        const indicator = priceHeader.querySelector('.sort-indicator');
        const indicatorText = indicator ? indicator.textContent : '';
        priceHeader.innerHTML = `Price [ ${currencySelect.value} ] <span class="sort-indicator">${indicatorText}</span>`;
      }
      
      saveSettings();
      applyFilters();
    });

    // Restaurar configurações salvas
    const savedSettings = loadSettings();
    if (savedSettings) {
      // Restaurar filtros
      if (savedSettings.searchText) searchInput.value = savedSettings.searchText;
      if (savedSettings.manufacturerFilter) manufacturerSelect.value = savedSettings.manufacturerFilter;
      if (savedSettings.typeFilter) typeSelect.value = savedSettings.typeFilter;
      if (savedSettings.statusFilter) statusSelect.value = savedSettings.statusFilter;
      manufacturerSelect._syncBox?.(); typeSelect._syncBox?.(); statusSelect._syncBox?.(); // rótulos custom restaurados
      if (savedSettings.currencyFilter) {
        currencySelect.value = savedSettings.currencyFilter;
        currencySelect._syncBox?.();
        // Atualizar header
        const priceHeader = document.querySelector('#price-header');
        if (priceHeader) {
          const indicator = priceHeader.querySelector('.sort-indicator');
          const indicatorText = indicator ? indicator.textContent : '';
          priceHeader.innerHTML = `Price [ ${savedSettings.currencyFilter} ] <span class="sort-indicator">${indicatorText}</span>`;
        }
      }
      
      // Restaurar filtro Warbond
      if (savedSettings.showOnlyWarbond) {
        showOnlyWarbond = true;
        wbBtnOn();
      }

      // Restaurar favoritos
      if (savedSettings.showOnlyFavorites) {
        showOnlyFavorites = true;
        updateFavToggle();
      }
      
      // Restaurar ordenação
      if (savedSettings.currentSort) {
        currentSort = savedSettings.currentSort;

        // Atualizar indicadores visuais no cabeçalho atual
        thead.querySelectorAll('th[data-sort]').forEach(h => {
          const indicator = h.querySelector('.sort-indicator');
          if (!indicator) return;
          indicator.textContent = (h.getAttribute('data-sort') === currentSort.column) ? (currentSort.ascending ? '▲' : '▼') : '';
        });
      }
      
      // Aplicar filtros restaurados
      applyFilters();
    }

    // Focar e selecionar o campo de busca após renderizar
    setTimeout(() => {
      const searchInput = document.getElementById('search-input');
      if (searchInput) {
        searchInput.focus();
        searchInput.select();
        console.log('✅ Search input focused and selected');
      }
    }, 100);

  }

  // Função auxiliar para obter container sizes
  function getContainerSizes(shipName) {
    if (!uexAPI || !shipName) return '-';
    
    const vehicleData = uexAPI.getVehicleByName(shipName);
    
    if (!vehicleData || !vehicleData.container_sizes) {
      return '-';
    }

    return uexAPI.formatContainerSizes(vehicleData.container_sizes);
  }

  function getPadType(shipName) {
    if (!uexAPI || !shipName) return '-';
    
    const vehicleData = uexAPI.getVehicleByName(shipName);
    
    if (!vehicleData || !vehicleData.pad_type) {
      return '-';
    }

    return uexAPI.formatPadType(vehicleData.pad_type);
  }

  /* ================= CARREGAMENTO DE DADOS (compartilhado) ================= */

  // promessa compartilhada: evita carregamento duplicado (pré-load x abertura manual)
  let dataLoadPromise = null;
  let dataLoaded = false;
  let lastPricesRefresh = 0;    // horário da última atualização de preços RSI
  let activeApplyFilters = null; // hook para o atualizador re-renderizar a tabela
  let rwxPendingPriceRerender = false; // re-render adiado enquanto há nave expandida
  let activeFocusFilter = null;  // hook para focar/limpar filtros a partir das notificações
  // ===== Holo Viewer: visualizador 3D PRÓPRIO (OpenCTM + Three.js), via RWXHolo3D =====
  // Substitui o antigo iframe do holoviewer da RSI. Mantém UM visualizador (um contexto WebGL)
  // cujo canvas é movido para a linha ativa — mover um canvas NÃO recarrega nada, então trocar
  // de nave é instantâneo e sem reCAPTCHA (o modelo .ctm é resolvido e baixado por conta própria).
  const rwxHolo = {
    PANEL_H: 510,
    viewer: null,
    owner: null, // { ship, holoContent, deactivate }
    _ensure() {
      if (this.viewer) return true;
      if (!window.RWXHolo3D) return false; // libs 3D (three/ctm/lzma/holo3d) não carregaram
      this.viewer = window.RWXHolo3D.create({ height: this.PANEL_H });
      return true;
    },
    open(ship, holoContent, deactivate) {
      if (!this._ensure()) {
        holoContent.innerHTML = '<div style="height:' + this.PANEL_H + 'px;display:flex;align-items:center;justify-content:center;color:#88c0d0;font:bold 13px Electrolize,Arial,sans-serif;text-align:center;">3D viewer indisponível (bibliotecas não carregaram).<br>Recarregue a extensão.</div>';
        return;
      }
      // tira a posse da linha anterior (volta as abas dela p/ Photos)
      if (this.owner && this.owner.holoContent !== holoContent) { try { this.owner.deactivate && this.owner.deactivate(); } catch (e) {} }
      this.owner = { ship, holoContent, deactivate };
      // move o canvas (visualizador) para o placeholder desta linha — mover um canvas não recarrega nada
      holoContent.innerHTML = '';
      holoContent.appendChild(this.viewer.el);
      this.viewer.show();
      this.viewer.loadShip(ship);
    },
    // trocou p/ Photos/Videos mas a linha segue expandida: pausa a renderização (canvas fica no lugar)
    hideIfOwner(holoContent) { if (this.owner && this.owner.holoContent === holoContent && this.viewer) this.viewer.pause(); },
    // solta a posse (linha recolheu / tabela re-renderizou): tira o canvas do DOM e pausa; o viewer segue vivo
    park() {
      if (this.viewer) { this.viewer.pause(); if (this.viewer.el.parentElement) this.viewer.el.parentElement.removeChild(this.viewer.el); }
      this.owner = null;
    },
    parkIfIn(node) { if (this.owner && node && node.contains && node.contains(this.owner.holoContent)) this.park(); },
    reposition() { /* não é mais necessário: o canvas fica no fluxo normal da linha */ },
    // fecha o viewer (modal fechado): libera o contexto WebGL
    destroy() { try { if (this.viewer) this.viewer.dispose(); } catch (e) {} this.viewer = null; this.owner = null; }
  };
  let progressCb = null; // callback de progresso ativo (o mais recente vence)

  function ensureDataLoaded(onProgress) {
    if (onProgress) progressCb = onProgress;
    const progress = msg => { if (progressCb) progressCb(msg); };

    // já carregado nesta sessão: resolve imediatamente
    if (dataLoaded) return Promise.resolve();
    // carregamento em andamento: reaproveita a mesma promessa
    if (dataLoadPromise) return dataLoadPromise;

    dataLoadPromise = (async () => {
      const canFetchDirectly = window.location.hostname.includes('robertsspaceindustries.com');

      // Inicializar UEX API primeiro
      progress('Loading UEX Corp data...');
      await initUEXAPI();

      console.log('Searching for data from Ship Matrix...');
      progress('Loading ships...');

      // Buscar dados principais (Ship Matrix) - verificar cache primeiro
      const cachedShipMatrix = getCache(CACHE_SHIP_MATRIX_KEY, CACHE_DURATION_24H);

      if (cachedShipMatrix) {
        allShips = cachedShipMatrix;
        console.log(`${allShips.length} ships loaded from cache`);
      } else if (!canFetchDirectly) {
        // Não está no RSI e não tem cache
        throw new Error('Ship data not available. Please open the extension on robertsspaceindustries.com first to load the data.');
      } else {
        const resMatrix = await fetch(API_SHIP_MATRIX);
        if (!resMatrix.ok) throw new Error(`Error searching for Ship Matrix: ${resMatrix.status}`);
        const jsonMatrix = await resMatrix.json();
        if (!jsonMatrix?.data) throw new Error('Ship Matrix data not found.');
        allShips = jsonMatrix.data;
        setCache(CACHE_SHIP_MATRIX_KEY, allShips);
        console.log(`${allShips.length} ships loaded from Ship Matrix`);
      }

      // A Ship Matrix da RSI parou de retornar Hull HP / Shield HP / combustível:
      // preenchemos essas specs com os dados extraídos do jogo da SC Wiki (já em cache).
      if (uexAPI && typeof uexAPI.getVehicleByName === 'function') {
        let mergedSpecs = 0;
        allShips.forEach(ship => {
          const d = uexAPI.getVehicleByName(ship.name);
          if (!d) return;
          if (!ship.hull_hp && d.hull_hp != null) ship.hull_hp = d.hull_hp;
          if (!ship.shield_hp && d.shield_hp != null) ship.shield_hp = d.shield_hp;
          if (!ship.quantum_fuel_tanks && d.quantum_fuel != null) ship.quantum_fuel_tanks = d.quantum_fuel;
          if (!ship.hydrogen_fuel_tanks && d.hydrogen_fuel != null) ship.hydrogen_fuel_tanks = d.hydrogen_fuel;
          if (ship.hull_hp || ship.shield_hp) mergedSpecs++;
        });
        console.log('🔧 Specs preenchidas via SC Wiki (Hull/Shield/Fuel):', mergedSpecs, 'naves');
      }

      // Buscar preços USD: RSI oficial primeiro, UEX preenche lacunas
      if (canFetchDirectly) {
        progress('Fetching USD prices...');
        pricesData = await fetchPricesRSI();

        // naves fora de venda não existem na API da RSI — completa com UEX
        const uexPrices = await fetchPricesUEX();
        if (uexPrices) {
          if (!pricesData) {
            console.log('↩️ Fallback: usando somente preços UEX');
            pricesData = uexPrices;
          } else {
            let filled = 0;
            for (const [name, p] of Object.entries(uexPrices)) {
              if (!pricesData[name]) { pricesData[name] = p; filled++; }
            }
            if (filled) console.log('➕', filled, 'naves fora de venda completadas com UEX');
          }
        }
        lastPricesRefresh = Date.now(); // marca a última atualização de preços
        updateLastRefreshLabel();
      }

      // Buscar preços aUEC
      if (canFetchDirectly) {
        progress('Fetching aUEC prices...');
        auecPricesData = await fetchAUECPricesUEX();
      }

      // Buscar Loaner Matrix
      if (canFetchDirectly) {
        progress('Loading Loaner Matrix...');
        await fetchLoanerMatrix();
      }

      dataLoaded = true;
      console.log('✅ RWX: todos os dados prontos');
    })().catch(e => {
      // limpa a promessa para permitir nova tentativa depois de uma falha
      dataLoadPromise = null;
      throw e;
    });

    return dataLoadPromise;
  }

  async function loadShips() {
    overlay.style.display = 'block';

    // dados pré-carregados: renderiza instantaneamente
    if (dataLoaded) {
      renderShips(allShips);
      setTimeout(() => {
        const searchInput = document.getElementById('search-input');
        if (searchInput) { searchInput.focus(); searchInput.select(); }
      }, 100);
      return;
    }

    content.innerHTML = '<p style="text-align:center; margin-top:50px;">Initializing...</p>';

    try {
      // conecta o progresso à UI (funciona também se o pré-load já estiver em andamento)
      await ensureDataLoaded(msg => {
        content.innerHTML = `<p style="text-align:center; margin-top:50px;">${msg}</p>`;
      });

      renderShips(allShips);

      // Focar campo de busca após carregar
      setTimeout(() => {
        const searchInput = document.getElementById('search-input');
        if (searchInput) {
          searchInput.focus();
          searchInput.select();
          console.log('✅ Search input focused and selected');
        }
      }, 100);

    } catch (e) {
      console.error('❌ Erro:', e);
      content.innerHTML = `
        <div style="text-align:center; margin-top:50px; padding:20px;">
          <h3 style="color:#dc3545;">⚠️ Error</h3>
          <p style="color:#888; margin:20px 0; white-space:pre-wrap;">${e.message}</p>
          <div style="margin-top:30px; padding:20px; background:#161b22; border-radius:8px; text-align:left; font-size:13px;">
            <p style="color:#1e90ff; font-weight:bold; margin-bottom:10px;">💡 Try:</p>
            <ol style="color:#888; margin:0; padding-left:20px; line-height:1.8;">
              <li>Reload page (F5)</li>
              <li>Check your internet connection</li>
              <li>Try again in a few moments</li>
            </ol>
          </div>
        </div>
      `;
    }
  }

  /* ================= API PÚBLICA ================= */

  window.RWXShipViewer = {
    open: () => {
      if (overlay.style.display === 'block') {
        console.log('⚠️ Viewer already open');
        return;
      }
      loadShips();
    },
    close: closeViewer,
    toggle: () => {
      if (overlay.style.display === 'block') {
        closeViewer();
      } else {
        loadShips();
      }
    },
    // dispara notificações de teste cobrindo cada cenário (preço sobe/cai, warbond, nova)
    testNotifications: () => {
      // sorteia 4 naves distintas aleatórias (para variar o subtítulo e os cenários)
      const pool = (allShips || []).map(s => s.name);
      const picks = []; const avail = pool.slice();
      while (picks.length < 4 && avail.length) picks.push(avail.splice(Math.floor(Math.random() * avail.length), 1)[0]);
      const names = picks.length >= 4 ? picks : ['300i', 'Cutlass Black', 'Polaris', 'Tyilui'];
      const oldMap = {}, newMap = {};
      // 1) preço subiu
      oldMap[names[0]] = { msrp: 11000, warbond: null, warbondAvailable: false };
      newMap[names[0]] = { msrp: 12500, warbond: null, warbondAvailable: false };
      // 2) preço caiu + warbond ficou disponível
      oldMap[names[1]] = { msrp: 9500, warbond: 9000, warbondAvailable: false };
      newMap[names[1]] = { msrp: 9000, warbond: 8500, warbondAvailable: true };
      // 3) warbond encerrado
      oldMap[names[2]] = { msrp: 90000, warbond: 87500, warbondAvailable: true };
      newMap[names[2]] = { msrp: 90000, warbond: 87500, warbondAvailable: false };
      // 4) nova nave na loja
      newMap[names[3]] = { msrp: 42500, warbond: 38500, warbondAvailable: true };
      notifyPriceChanges(oldMap, newMap);
      console.log('🧪 Notificações de teste disparadas (4 cenários)');
    },
    clearUEXCache: () => {
      if (uexAPI) {
        uexAPI.clearCache();
        console.log('✅ UEX cache is clear');
      }
    },
    getUEXData: (shipName) => {
      if (uexAPI) {
        return uexAPI.getVehicleByName(shipName);
      }
      return null;
    }
  };

  /* ================= ATUALIZAÇÃO PERIÓDICA DE PREÇOS ================= */

  // Intervalo desejado conforme o relógio UTC.
  // CIG costuma alterar preços às 16h UTC, então a verificação acelera nessa janela:
  //   16:00–16:10 UTC → a cada 1 min
  //   16:10–16:30 UTC → a cada 5 min
  //   demais horários → a cada 30 min
  function getRefreshInterval() {
    const now = new Date();
    const mins = now.getUTCHours() * 60 + now.getUTCMinutes();
    if (mins >= 960 && mins < 970) return 1 * 60 * 1000;
    if (mins >= 970 && mins < 990) return 5 * 60 * 1000;
    return 30 * 60 * 1000;
  }

  // Atualiza o indicador "Updated HH:MM UTC" no header
  function updateLastRefreshLabel() {
    const el = document.getElementById('rwx-last-update');
    if (!el || !lastPricesRefresh) return;
    // horário local do usuário (ex.: "Prices updated at 0:04")
    const d = new Date(lastPricesRefresh);
    const mm = String(d.getMinutes()).padStart(2, '0');
    el.textContent = `Prices updated at ${d.getHours()}:${mm}`;
  }

  /* ===== Histórico de CCU (gráfico meses × anos + alerta de janelas) ===== */
  // Lê os JSONs publicados no repo do GitHub (gerados pelo RWX CCU Backfill/Update).
  // Gráfico de sazonalidade: eixo X = meses (Jan..Dec), eixo Y = anos (uma faixa por ano).
  const RWX_CCU_BASE = 'https://raw.githubusercontent.com/rwxlff/RWX-Ship-Viewer/main/ccu-history';
  const RWX_MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
  let _rwxCcuIndex = null;              // Promise<Map nomeNormalizado -> id>
  const _rwxCcuShips = new Map();       // id -> dados da nave (ou null)
  const _rwxCcuNorm = (s) => String(s || '').toLowerCase().replace(/[^a-z0-9]/g, '');
  const _rwxIso = (d) => d.getFullYear() + '-' + String(d.getMonth() + 1).padStart(2, '0') + '-' + String(d.getDate()).padStart(2, '0');
  const _rwxMonthOf = (iso) => parseInt(String(iso).split('-')[1], 10) - 1;
  const _rwxDayOf = (iso) => parseInt(String(iso).split('-')[2], 10);
  const _rwxYear = (iso) => parseInt(String(iso).split('-')[0], 10);
  const _rwxFmtDate = (iso) => { if (!iso) return '—'; const p = String(iso).split('-'); return p.length === 3 ? (parseInt(p[2], 10) + ' ' + (RWX_MONTHS[parseInt(p[1], 10) - 1] || '?') + ' ' + p[0]) : iso; };
  const _rwxMd = (iso) => (RWX_MONTHS[_rwxMonthOf(iso)] || '?') + ' ' + _rwxDayOf(iso);
  const _rwxDayFrac = (iso) => { const p = String(iso || '').split('-').map(Number); if (p.length !== 3 || !p[0]) return 0; const dim = new Date(p[0], p[1], 0).getDate() || 30; return (p[1] - 1) + (p[2] - 1) / dim; }; // 0..12 (mês + fração do dia)

  function _rwxCcuIndexLoad() {
    if (!_rwxCcuIndex) {
      _rwxCcuIndex = fetch(RWX_CCU_BASE + '/index.json')
        .then(r => r.ok ? r.json() : [])
        .then(arr => { const m = new Map(); (Array.isArray(arr) ? arr : []).forEach(e => { if (e && e.name != null) m.set(_rwxCcuNorm(e.name), e.id); }); return m; })
        .catch(() => new Map());
    }
    return _rwxCcuIndex;
  }
  async function _rwxCcuFetch(name) {
    const idx = await _rwxCcuIndexLoad();
    const key = _rwxCcuNorm(name);
    let id = idx.get(key);
    // nomes do scorg e do SC Wiki divergem às vezes -> tenta "contém" como fallback
    if (id == null) { for (const [k, v] of idx) { if (k.includes(key) || key.includes(k)) { id = v; break; } } }
    if (id == null) return null;
    if (_rwxCcuShips.has(id)) return _rwxCcuShips.get(id);
    const data = await fetch(RWX_CCU_BASE + '/ships/' + id + '.json').then(r => r.ok ? r.json() : null).catch(() => null);
    _rwxCcuShips.set(id, data);
    return data;
  }

  // ----- consulta rápida de preços (prices.json: { id:[msrp,warbond] } em USD) -----
  // Preenche msrp/warbond/savings na tabela a partir do arquivo mantido pelo cron.
  let _rwxPricesMap = null;       // Map(nomeNormalizado -> {msrp, warbond}) em CENTAVOS (base USD)
  let _rwxPricesList = null;      // [{name, msrp}] em centavos, ordenado por msrp desc (p/ CCUs)
  let _rwxPricesPromise = null;
  function _rwxPricesLoad() {
    if (!_rwxPricesPromise) {
      _rwxPricesPromise = Promise.all([
        fetch(RWX_CCU_BASE + '/index.json').then(r => r.ok ? r.json() : []).catch(() => []),
        fetch(RWX_CCU_BASE + '/prices.json').then(r => r.ok ? r.json() : {}).catch(() => ({}))
      ]).then(([idx, px]) => {
        const m = new Map(); const list = [];
        (Array.isArray(idx) ? idx : []).forEach(e => {
          if (!e || e.name == null) return;
          const p = px && px[e.id];
          if (Array.isArray(p)) {
            const msrp = (p[0] != null) ? Math.round(p[0] * 100) : null;    // USD -> centavos
            const warbond = (p[1] != null) ? Math.round(p[1] * 100) : null;
            m.set(_rwxCcuNorm(e.name), { msrp, warbond });
            if (msrp != null) list.push({ name: e.name, msrp });
          }
        });
        list.sort((a, b) => b.msrp - a.msrp);   // mais caras primeiro
        _rwxPricesMap = m; _rwxPricesList = list;
        return m;
      }).catch(() => { _rwxPricesMap = new Map(); _rwxPricesList = []; return _rwxPricesMap; });
    }
    return _rwxPricesPromise;
  }
  // até `limit` naves com preço padrão ABAIXO do warbond da nave notificada, as mais próximas
  // (maior preço primeiro). Base para os caminhos de CCU: de uma nave mais barata até o warbond.
  function _rwxCcuSources(notifiedName, warbondCents, limit) {
    if (!_rwxPricesList || warbondCents == null) return null;
    const nn = _rwxCcuNorm(notifiedName);
    const out = [];
    for (const s of _rwxPricesList) {            // já ordenada desc -> as mais próximas abaixo vêm primeiro
      if (s.msrp >= warbondCents) continue;
      if (_rwxCcuNorm(s.name) === nn) continue;
      out.push(s);
      if (out.length >= (limit || 10)) break;
    }
    return out;
  }
  // preços do GitHub para uma nave (em centavos), com fallback por nome aproximado
  function _rwxPriceFor(name) {
    if (!_rwxPricesMap) return null;
    const key = _rwxCcuNorm(name);
    let e = _rwxPricesMap.get(key);
    if (!e) { for (const [k, v] of _rwxPricesMap) { if (k.includes(key) || key.includes(k)) { e = v; break; } } }
    return e || null;
  }
  // transforma a lista de eventos em períodos "à venda": [{start,end,event,price,warbond,openEnded}]
  // IMPORTANTE: warbond é um SUB-INTERVALO dentro da disponibilidade (não marca o período inteiro).
  // Muitas naves ficam continuamente à venda (período aberto) com warbonds curtos no meio (ex.:
  // Cutlass Black, Gladius) — antes o período inteiro virava warbond. Agora dividimos nos limites
  // warbond/warbond_ended: standard → warbond → standard, cada trecho com sua cor.
  function _rwxCcuPeriods(events) {
    const periods = []; let open = null; let lastStdPrice = null;
    const close = (date) => { if (open) { open.end = date; periods.push(open); open = null; } };
    const openSeg = (date, event, price, warbond) => { open = { start: date, end: null, event: event || null, price: (price != null ? price : null), warbond: !!warbond, openEnded: false }; };
    (events || []).forEach(ev => {
      if (!ev || !ev.date) return;
      if (ev.type === 'available') {
        close(ev.date);                                   // fecha o anterior sem "no_longer" explícito
        // nova disponibilidade num preço DIFERENTE do anterior = mudança de preço (seta ↑/↓)
        const changedAv = (ev.price != null && lastStdPrice != null && ev.price !== lastStdPrice);
        const upAv = changedAv ? (ev.price > lastStdPrice) : false;
        const prevAv = changedAv ? lastStdPrice : null;
        if (ev.price != null) lastStdPrice = ev.price;
        openSeg(ev.date, ev.event, ev.price != null ? ev.price : lastStdPrice, false);
        if (changedAv) { open.priceMark = true; open.priceUp = upAv; open.prevPrice = prevAv; }
      } else if (ev.type === 'no_longer') {
        close(ev.date);
      } else if (ev.type === 'warbond') {
        const prevEvent = open ? open.event : (ev.event || null);
        close(ev.date);                                   // encerra o trecho standard
        openSeg(ev.date, ev.event || prevEvent, (ev.warbond != null ? ev.warbond : null), true); // abre o warbond
      } else if (ev.type === 'warbond_ended') {
        if (open && open.warbond) { const prevEvent = open.event; close(ev.date); openSeg(ev.date, prevEvent, lastStdPrice, false); } // reabre standard (segue à venda)
      } else if (ev.type === 'price_change') {
        // mudança de preço do standard (ex.: $100 -> $110) DENTRO de uma disponibilidade: divide o
        // trecho standard e marca o ponto (priceMark) para aparecer no gráfico.
        if (ev.price != null) {
          const upPc = (lastStdPrice != null) ? (ev.price > lastStdPrice) : true;
          const prevPc = lastStdPrice;
          lastStdPrice = ev.price;
          if (open && !open.warbond) { const prevEvent = open.event; close(ev.date); openSeg(ev.date, ev.event || prevEvent, ev.price, false); open.priceMark = true; open.priceUp = upPc; open.prevPrice = prevPc; }
        }
      }
    });
    if (open) { open.openEnded = true; periods.push(open); } // ainda à venda
    return periods;
  }
  // disponibilidades LIMPAS p/ detecção de janelas: uma por venda (available/warbond -> no_longer),
  // SEM dividir em sub-segmentos de warbond. Usar os períodos de cor (que dividem no warbond) criava
  // inícios espúrios que fundiam janelas vizinhas (ex.: Valkyrie juntava May+Jun+Jul num bloco só).
  function _rwxCcuSalePeriods(events) {
    const spans = []; let start = null, wb = false;
    (events || []).forEach(ev => {
      if (!ev || !ev.date) return;
      if (ev.type === 'available' || ev.type === 'warbond') {
        if (start == null) { start = ev.date; wb = (ev.type === 'warbond'); }
        else if (ev.type === 'warbond') wb = true;
      } else if (ev.type === 'no_longer') {
        if (start != null) { spans.push({ start: start, end: ev.date, warbond: wb }); start = null; wb = false; }
      }
    });
    if (start != null) spans.push({ start: start, end: null, warbond: wb, openEnded: true });
    return spans;
  }
  // janelas (épocas): agrupa SEGMENTOS por posição no calendário (não por mês exato), de modo que
  // vendas em meses adjacentes da mesma temporada entrem na MESMA janela (ex.: Sep+Oct do Cutlass Red).
  // Regras: recorrência em >=50% dos anos; extensão JUSTA aos segmentos (não atravessa meses vazios);
  // o FIM de disponibilidades longas (> ~2 meses) é IGNORADO (ex.: a venda de 2022-05→11 não deve
  // esticar a janela de May até Jul); sem sobreposição entre janelas; até 5 janelas.
  function _rwxCcuWindows(periods, todayIso) {
    let minY = Infinity, maxY = -Infinity;
    periods.forEach(p => { minY = Math.min(minY, _rwxYear(p.start)); maxY = Math.max(maxY, _rwxYear(p.start), _rwxYear(p.end || todayIso)); });
    const totalYears = (isFinite(minY) && isFinite(maxY)) ? (maxY - minY + 1) : 0;
    // recorrência: MAIS de 50% dos anos distintos (estritamente). floor(N/2)+1 -> 2 anos exige os 2,
    // 3 -> 2, 4 -> 3, 6 -> 4. Um cluster que não bate >50% dos anos (ex.: só 1 de 2 anos) cai fora.
    const minYearsReq = Math.min(totalYears || 1, Math.floor(totalYears / 2) + 1);
    // Uma "janela de CCU" é um EVENTO DE VENDA curto (dias a ~5 semanas). Disponibilidades médias/
    // longas (> SALE_MAX dias) são disponibilidade geral da nave, NÃO uma temporada recorrente de CCU,
    // então são excluídas da detecção de janelas. Isso evita janelas espúrias no início do ano (ex.:
    // Valkyrie em Jan/Fev/Mar, que vinham de trechos de 39-71 dias) sem afetar as vendas curtas reais.
    const SALE_MAX = 35; // dias
    const durDays = (p) => { const s = new Date(p.start + 'T00:00:00'), e = new Date((p.end || todayIso) + 'T00:00:00'); return (isNaN(s) || isNaN(e)) ? 0 : Math.round((e - s) / 86400000); };
    // Uma "janela" é uma TEMPORADA recorrente de venda. Regras:
    //  • conta-se 1 segmento por ano (o 1º da temporada); o 2º segmento do ano é OUTRA janela;
    //  • meses adjacentes entram na MESMA janela se forem a mesma temporada "deslizante" (ex.: a 1ª
    //    venda de fim de verão cai em Ago num ano e Set no outro) — mas a janela não pode ser larga;
    //  • recorrência = anos distintos com INÍCIO na janela, exigindo MAIS de 50%;
    //  • a LARGURA vem só das vendas CURTAS (disponibilidades longas contam o ano, mas não esticam).
    const _capFrac = SALE_MAX / 30;   // largura que um segmento longo pode sugerir (sem venda curta)
    const _spanMax = 1.4;             // uma janela abrange no máx. ~6 semanas de calendário
    // funde segmentos do MESMO ano que se sobrepõem/encostam (a venda e seu sub-segmento warbond),
    // SEM fundir vendas distintas do mesmo ano (ex.: as duas vendas de Set da Corsair ficam separadas).
    let _segs = periods.map(p => ({ sf: _rwxDayFrac(p.start), ef: _rwxDayFrac(p.end || todayIso), start: p.start, endDate: (p.end || todayIso), year: _rwxYear(p.start), wb: !!p.warbond, dur: durDays(p) }));
    _segs.sort((a, b) => a.year - b.year || a.sf - b.sf);
    const _merged = [];
    _segs.forEach(s => {
      const pv = _merged[_merged.length - 1];
      if (pv && pv.year === s.year && s.sf <= pv.ef + 0.03) { if (s.ef > pv.ef) { pv.ef = s.ef; pv.endDate = s.endDate; } pv.wb = pv.wb || s.wb; pv.dur = Math.round((new Date(pv.endDate) - new Date(pv.start)) / 86400000); }
      else _merged.push(Object.assign({}, s));
    });
    _merged.forEach(s => s.short = s.dur <= SALE_MAX);
    _merged.sort((a, b) => a.sf - b.sf);
    // agrupa por proximidade (≤GAP), limitado a ~6 semanas de span, com no máx. 1 segmento por ano
    const GAP = 0.65;
    const clusters = [];
    _merged.forEach(it => {
      const last = clusters[clusters.length - 1];
      if (last && (it.sf - last.lastSf) <= GAP && (it.sf - last.minSf) <= _spanMax && !last.years.has(it.year)) {
        last.items.push(it); last.lastSf = it.sf; last.years.add(it.year);
      } else {
        clusters.push({ items: [it], lastSf: it.sf, minSf: it.sf, years: new Set([it.year]) });
      }
    });
    const scored = clusters.map(c => {
      let minFrac = Infinity, minStart = null, mxShort = -Infinity, mxShortEnd = null, mxAny = -Infinity, mxAnyEnd = null, wb = false;
      c.items.forEach(i => {
        if (i.wb) wb = true;
        if (i.sf < minFrac) { minFrac = i.sf; minStart = i.start; }
        if (i.short && i.ef > mxShort) { mxShort = i.ef; mxShortEnd = i.endDate; }
        const cap = Math.min(i.ef, i.sf + _capFrac);
        if (cap > mxAny) { mxAny = cap; mxAnyEnd = i.endDate; }
      });
      let maxFrac = (mxShort > -Infinity) ? mxShort : mxAny;
      let maxEnd = (mxShort > -Infinity) ? mxShortEnd : mxAnyEnd;
      if (maxFrac < minFrac) { maxFrac = minFrac; maxEnd = minStart; }
      const ys = c.years.size;                      // anos distintos com INÍCIO na janela
      const pct = totalYears > 0 ? Math.round((ys / totalYears) * 100) : 0;
      return { m: Math.floor(minFrac), minFrac, maxFrac, minStart, maxEnd, count: c.items.length, ys, wb, pct };
    }).filter(o => o.ys >= minYearsReq)   // só épocas recorrentes (>50% dos anos distintos)
      .map(o => Object.assign(o, { score: o.count * 2 + o.ys + (o.wb ? 3 : 0) })) // relevância (+bônus warbond)
      .sort((a, b) => b.score - a.score || b.count - a.count)
      .slice(0, 6)
      .sort((a, b) => a.minFrac - b.minFrac);
    // uma janela NÃO pode avançar sobre a seguinte: corta o fim da anterior no início da próxima.
    for (let i = 0; i < scored.length - 1; i++) {
      if (scored[i].maxFrac > scored[i + 1].minFrac) scored[i].maxFrac = Math.max(scored[i].minFrac, scored[i + 1].minFrac);
    }
    return scored;
  }
  async function _rwxCcuCompute(shipName) {
    let data = null; try { data = await _rwxCcuFetch(shipName); } catch (e) { /* rede: trata como sem dados */ }
    if (!data || !Array.isArray(data.events) || !data.events.length) return null;
    const periods = _rwxCcuPeriods(data.events);
    const todayIso = _rwxIso(new Date());
    if (!periods.length) {
      // sem vendas de CCU: ainda mostramos o que houver — um segmento CINZA do "valor inicial"
      // (evento 'introduced') até hoje, representando que a nave existe mas nunca entrou em CCU.
      const intro = (data.events || []).find(e => e && e.type === 'introduced' && e.date);
      if (intro) {
        const price = intro.price != null ? intro.price : (data.current_value != null ? data.current_value : null);
        const gray = [{ start: intro.date, end: null, openEnded: true, gray: true, price: price, event: 'Never sold via CCU' }];
        return { data, periods: gray, windows: [], todayIso, noSales: true };
      }
      return null;
    }
    // candidatos a janela = vendas LIMPAS (disponibilidades curtas) + intervalos de WARBOND.
    // Assim, naves SEMPRE disponíveis (ex.: Prospector) ainda têm janelas: as temporadas de warbond
    // (ex.: Jul), que ficam disponíveis para alerta. Para naves com vendas curtas, os warbonds só
    // reforçam as mesmas janelas.
    const _cands = _rwxCcuSalePeriods(data.events).concat(periods.filter(p => p.warbond));
    return { data, periods, windows: _rwxCcuWindows(_cands, todayIso), todayIso };
  }

  // tooltip flutuante (fundo translúcido, igual às notificações)
  function _rwxCcuTip() {
    let tip = document.getElementById('rwx-ccu-tip');
    if (!tip) { tip = document.createElement('div'); tip.id = 'rwx-ccu-tip'; tip.style.cssText = 'position:fixed;z-index:2147483647;pointer-events:none;display:none;background:rgba(13,28,44,.78);-webkit-backdrop-filter:blur(2px);backdrop-filter:blur(2px);border:1px solid rgba(64,169,255,.4);border-radius:7px;padding:8px 10px;font-family:Electrolize,Arial,sans-serif;font-size:11.5px;color:#dceaf5;box-shadow:0 6px 20px rgba(0,0,0,.5);max-width:320px;'; document.body.appendChild(tip); }
    return tip;
  }
  function _rwxTipFollow(tip, e) { const pad = 14; let x = e.clientX + pad, y = e.clientY + pad; const r = tip.getBoundingClientRect(); if (x + r.width > innerWidth) x = e.clientX - r.width - pad; if (y + r.height > innerHeight) y = e.clientY - r.height - pad; tip.style.left = x + 'px'; tip.style.top = y + 'px'; }
  // Tooltip personalizada GLOBAL: um único handler por "root" converte qualquer `title` nativo
  // (ou os pares data-tip-t/data-tip-d) na tooltip do projeto — mesmo estilo dos itens do gráfico.
  // Remove o `title` para não disparar a tooltip nativa do navegador.
  function rwxInstallGlobalTips(root) {
    if (!root || root._rwxTips) return; root._rwxTips = true;
    const tip = _rwxCcuTip();
    const e2 = (s) => String(s).replace(/[<>&]/g, c => ({ '<': '&lt;', '>': '&gt;', '&': '&amp;' }[c]));
    let cur = null;
    const grab = (el) => { if (el.hasAttribute('title')) { const t = el.getAttribute('title'); if (t) el.setAttribute('data-tip', t); el.removeAttribute('title'); } };
    const render = (el) => {
      const tt = el.getAttribute('data-tip-t');
      if (tt != null) { tip.innerHTML = `<div style="font-weight:700;color:#cfe6f5;margin-bottom:3px;">${e2(tt)}</div><div style="color:#9fc4dd;">${e2(el.getAttribute('data-tip-d') || '')}</div>`; return true; }
      const t = el.getAttribute('data-tip');
      if (t) { tip.textContent = t; return true; }
      return false;
    };
    const hide = () => { if (cur) { tip.style.display = 'none'; tip._own = null; cur = null; } };
    root.addEventListener('mouseover', (e) => {
      const el = e.target.closest('[title],[data-tip],[data-tip-t]');
      if (!el || !root.contains(el)) { hide(); return; }
      grab(el);
      if (!render(el)) { hide(); return; }
      cur = el; tip._own = 'g'; tip.style.display = 'block';
    }, true);
    root.addEventListener('mousemove', (e) => { if (!cur) return; grab(cur); render(cur); _rwxTipFollow(tip, e); }, true);
    root.addEventListener('mouseleave', hide, true);
  }

  // desenha o gráfico a partir do resultado de _rwxCcuCompute
  function rwxRenderCcuChart(panelBody, c) {
    const esc = (s) => String(s == null ? '' : s).replace(/[&<>"]/g, ch => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[ch]));
    const periods = c.periods, windows = c.windows, todayIso = c.todayIso;
    let minY = Infinity, maxY = -Infinity;
    periods.forEach(p => { minY = Math.min(minY, _rwxYear(p.start)); maxY = Math.max(maxY, _rwxYear(p.start), _rwxYear(p.end || todayIso)); });
    const years = []; for (let y = minY; y <= maxY; y++) years.push(y);
    const W = 960, mL = 52, mR = 16, mT = 24, mB = 10, laneH = 26;
    const plotW = W - mL - mR, colW = plotW / 12;
    const H = mT + years.length * laneH + mB;
    const xAt = (iso) => mL + _rwxDayFrac(iso) * colW;
    const laneTop = (y) => mT + (y - minY) * laneH;
    const cY = (y) => laneTop(y) + laneH / 2;
    const COL_SALE = '#36a6ff', COL_WB = '#2ec16b', COL_NOW = '#ffc24d', COL_GRAY = '#6a8aa0'; // warbond=verde; on sale now=borda amarela; cinza=sem venda (ex.: só "valor inicial")
    let svg = '';
    for (let m = 0; m < 12; m++) { svg += `<rect x="${(mL + m * colW).toFixed(1)}" y="${mT}" width="${colW.toFixed(1)}" height="${years.length * laneH}" fill="${m % 2 ? 'rgba(64,169,255,.05)' : 'rgba(64,169,255,.015)'}"/>`; }
    years.forEach(y => { const yt = laneTop(y); svg += `<line x1="${mL}" y1="${yt}" x2="${W - mR}" y2="${yt}" stroke="rgba(64,169,255,.1)" stroke-width="1"/>`; svg += `<text x="${mL - 8}" y="${cY(y) + 4}" text-anchor="end" font-size="11" font-weight="700" fill="#7fa8c4" font-family="Electrolize,Arial,sans-serif">${y}</text>`; });
    for (let m = 0; m < 12; m++) { svg += `<text x="${(mL + (m + 0.5) * colW).toFixed(1)}" y="${mT - 8}" text-anchor="middle" font-size="10.5" font-weight="700" fill="#6b8da6" font-family="Electrolize,Arial,sans-serif">${RWX_MONTHS[m]}</text>`; }
    svg += `<line x1="${mL}" y1="${mT}" x2="${W - mR}" y2="${mT}" stroke="rgba(64,169,255,.4)" stroke-width="1.5"/>`;
    svg += `<line x1="${mL}" y1="${mT}" x2="${mL}" y2="${mT + years.length * laneH}" stroke="rgba(64,169,255,.4)" stroke-width="1.5"/>`;
    const hit = [];
    periods.forEach((p, pi) => {
      const sIso = p.start, eIso = p.end || todayIso, sY = _rwxYear(sIso), eY = _rwxYear(eIso);
      const fillCol = p.gray ? COL_GRAY : (p.warbond ? COL_WB : COL_SALE); // cinza=sem venda | warbond=verde | standard=azul
      const now = p.openEnded && !p.gray;               // "on sale now" -> borda amarela (não se for cinza)
      const dotCol = now ? COL_NOW : fillCol;
      const cat = p.gray ? 'gray' : (now ? 'now' : (p.warbond ? 'wb' : 'sale')); // categoria p/ alternar pela legenda
      let pg = '';                                       // acumula os elementos deste período (agrupados p/ toggle)
      for (let y = sY; y <= eY; y++) {
        const x1 = (y === sY) ? xAt(sIso) : mL, x2 = (y === eY) ? xAt(eIso) : (W - mR), yy = cY(y), xa = Math.min(x1, x2), xb = Math.max(x1, x2);
        if (now) {
          // borda verde (linha mais larga atrás) + preenchimento da cor base (azul=standard / amarelo=warbond)
          pg += `<line x1="${xa.toFixed(1)}" y1="${yy}" x2="${xb.toFixed(1)}" y2="${yy}" stroke="${COL_NOW}" stroke-width="9" stroke-linecap="round"/>`;
          pg += `<line x1="${xa.toFixed(1)}" y1="${yy}" x2="${xb.toFixed(1)}" y2="${yy}" stroke="${fillCol}" stroke-width="4.5" stroke-linecap="round"/>`;
        } else {
          pg += `<line x1="${xa.toFixed(1)}" y1="${yy}" x2="${xb.toFixed(1)}" y2="${yy}" stroke="${fillCol}" stroke-width="7" stroke-linecap="round"/>`;
        }
        if (y === sY) {
          pg += `<circle cx="${xAt(sIso).toFixed(1)}" cy="${yy}" r="3.4" fill="#eaf6ff" stroke="${dotCol}" stroke-width="1.6"/>`;
          if (p.priceMark) { // mudança de preço: seta LOGO ACIMA do ponto de abertura (▲ aumento / ▼ queda)
            const cx = xAt(sIso), col = p.priceUp ? '#e0564b' : '#2ec16b', ay = yy - 9;
            const tri = p.priceUp
              ? `${cx.toFixed(1)},${(ay - 4).toFixed(1)} ${(cx - 4).toFixed(1)},${(ay + 2).toFixed(1)} ${(cx + 4).toFixed(1)},${(ay + 2).toFixed(1)}`
              : `${cx.toFixed(1)},${(ay + 2).toFixed(1)} ${(cx - 4).toFixed(1)},${(ay - 4).toFixed(1)} ${(cx + 4).toFixed(1)},${(ay - 4).toFixed(1)}`;
            pg += `<polygon points="${tri}" fill="${col}" stroke="#0a1623" stroke-width="0.5"/>`;
          }
        }
        if (y === eY && !p.openEnded) pg += `<circle cx="${xAt(eIso).toFixed(1)}" cy="${yy}" r="3.4" fill="#0a1623" stroke="${dotCol}" stroke-width="1.6"/>`;
        hit.push({ x: xa, y: yy - laneH / 2 + 2, w: Math.max(xb - xa, 10), h: laneH - 4, pi, cat });
      }
      svg += `<g class="rwx-ccu-seg" data-cat="${cat}">${pg}</g>`;
    });
    // janelas principais: retângulo tracejado do início mais à esquerda ao fim mais à direita,
    // enquadrando todas as faixas de ano; + área transparente de hover (abaixo dos segmentos).
    const pad = 5, yTop = mT + 2, hH = years.length * laneH - 4;
    windows.forEach((w, wi) => {
      const xa = mL + w.minFrac * colW - pad, xb = mL + w.maxFrac * colW + pad;
      svg += `<g class="rwx-ccu-seg" data-cat="win"><rect x="${xa.toFixed(1)}" y="${yTop}" width="${(xb - xa).toFixed(1)}" height="${hH}" fill="none" stroke="rgba(159,196,221,.6)" stroke-width="1" stroke-dasharray="3 3" rx="2"/>`;
      svg += `<rect class="rwx-ccu-ewin" data-ew="${wi}" x="${xa.toFixed(1)}" y="${yTop}" width="${(xb - xa).toFixed(1)}" height="${hH}" fill="transparent" style="cursor:help"/></g>`;
    });
    // áreas de hover dos segmentos (por cima das janelas -> prioridade no segmento); data-cat p/ toggle
    hit.forEach(h => { svg += `<rect class="rwx-ccu-hit" data-cat="${h.cat}" data-pi="${h.pi}" x="${h.x.toFixed(1)}" y="${h.y.toFixed(1)}" width="${h.w.toFixed(1)}" height="${h.h.toFixed(1)}" fill="transparent" style="cursor:pointer"/>`; });
    panelBody.innerHTML = `<svg viewBox="0 0 ${W} ${H}" width="100%" style="display:block;overflow:visible" xmlns="http://www.w3.org/2000/svg">${svg}</svg>
      <div style="margin-top:10px;font-size:10px;color:#5a7a90;">
        <div style="display:flex;gap:24px;flex-wrap:wrap;align-items:center;justify-content:center;">
          <span data-leg="sale" style="cursor:pointer;user-select:none;transition:opacity .15s;" data-tip-t="Sale" data-tip-d="Regular CCU sale — reachable via CCU at its standard price during this period. Click to hide/show."><span style="display:inline-block;width:10px;height:10px;border-radius:2px;background:${COL_SALE};vertical-align:middle;margin-right:7px;"></span>Sale</span>
          <span data-leg="wb" style="cursor:pointer;user-select:none;transition:opacity .15s;" data-tip-t="Warbond" data-tip-d="CCU at a discounted warbond price, usually in limited quantity. Click to hide/show."><span style="display:inline-block;width:10px;height:10px;border-radius:2px;background:${COL_WB};vertical-align:middle;margin-right:7px;"></span>Warbond</span>
          <span data-leg="now" style="cursor:pointer;user-select:none;transition:opacity .15s;" data-tip-t="On sale now" data-tip-d="Currently available on CCU — the period is still open (no end recorded yet). Click to hide/show."><span style="display:inline-block;width:10px;height:10px;border-radius:2px;background:${COL_SALE};border:2px solid ${COL_NOW};box-sizing:border-box;vertical-align:middle;margin-right:7px;"></span>On sale now</span>
          <span><span style="cursor:help;" data-tip-t="Start" data-tip-d="Start of an availability period."><span style="display:inline-block;width:9px;height:9px;border-radius:50%;border:1.6px solid ${COL_SALE};background:#eaf6ff;vertical-align:middle;margin-right:7px;"></span>Start</span><span style="cursor:help;" data-tip-t="End" data-tip-d="End of an availability period."><span style="display:inline-block;width:9px;height:9px;border-radius:50%;border:1.6px solid ${COL_SALE};background:#0a1623;vertical-align:middle;margin:0 7px 0 16px;"></span>End</span></span>
          <span data-leg="win" style="cursor:pointer;user-select:none;transition:opacity .15s;" data-tip-t="Opportunity Windows" data-tip-d="Recurring periods (over 50% of the tracked years) when this ship has historically appeared on CCU — the likely times for a new sale. Click to hide/show."><span style="display:inline-block;width:14px;height:10px;border:1px dashed rgba(159,196,221,.75);border-radius:2px;vertical-align:middle;margin-right:7px;"></span>Opportunity Windows</span>
        </div>
        <div style="text-align:center;margin-top:6px;color:#4a6880;">Source: <a href="https://scorg.tools" target="_blank" rel="noopener" style="color:#5a86a6;text-decoration:none;border-bottom:1px dotted rgba(90,134,166,.6);">scorg.tools</a> · <a href="https://robertsspaceindustries.com" target="_blank" rel="noopener" style="color:#5a86a6;text-decoration:none;border-bottom:1px dotted rgba(90,134,166,.6);">RSI</a></div>
      </div>`;
    const tip = _rwxCcuTip();
    // (a legenda usa a tooltip personalizada GLOBAL via data-tip-t/data-tip-d — ver rwxInstallGlobalTips)
    // legenda clicável: oculta/mostra cada categoria no gráfico (segmentos + áreas de hover + janelas)
    const vis = { sale: true, wb: true, now: true, win: true };
    const applyVis = (cat) => { panelBody.querySelectorAll('[data-cat="' + cat + '"]').forEach(el => { el.style.display = vis[cat] ? '' : 'none'; }); };
    panelBody.querySelectorAll('[data-leg]').forEach(leg => {
      const cat = leg.getAttribute('data-leg');
      leg.addEventListener('click', () => {
        vis[cat] = !vis[cat];
        applyVis(cat);
        leg.style.opacity = vis[cat] ? '1' : '.4';           // legenda desativada fica esmaecida e riscada
        leg.style.textDecoration = vis[cat] ? 'none' : 'line-through';
      });
    });
    // hover da JANELA (área pontilhada, fora dos segmentos)
    panelBody.querySelectorAll('.rwx-ccu-ewin').forEach(rc => {
      rc.addEventListener('mouseenter', () => { const w = windows[+rc.getAttribute('data-ew')]; tip.innerHTML = `<div style="font-weight:700;color:#cfe6f5;margin-bottom:4px;">${RWX_MONTHS[w.m]} window <span style="color:#7fa8c4;font-weight:600;">(${w.pct}%)</span></div><div style="color:#9fc4dd;">${_rwxMd(w.minStart)} &ndash; ${_rwxMd(w.maxEnd)}</div><div style="color:#6b8da6;margin-top:3px;">${w.count} sale${w.count !== 1 ? 's' : ''} across ${years[0]}&ndash;${years[years.length - 1]}</div>`; tip._own = 'c'; tip.style.display = 'block'; });
      rc.addEventListener('mousemove', (e) => _rwxTipFollow(tip, e));
      rc.addEventListener('mouseleave', () => { if (tip._own === 'c') { tip.style.display = 'none'; tip._own = null; } });
    });
    // hover do SEGMENTO (período específico)
    panelBody.querySelectorAll('.rwx-ccu-hit').forEach(rc => {
      rc.addEventListener('mouseenter', () => {
        const p = periods[+rc.getAttribute('data-pi')];
        const endRef = p.end ? new Date(p.end) : new Date();
        const days = Math.max(1, Math.round((endRef - new Date(p.start)) / 86400000));
        const title = p.gray ? esc(p.event || 'Never sold via CCU') : (p.priceMark ? ((p.priceUp ? '▲' : '▼') + ' Price &rarr; $' + Number(p.price).toLocaleString()) : (esc(p.event || 'Standard sale') + (p.warbond ? ' · Warbond' : '')));
        const titleCol = p.gray ? COL_GRAY : (p.priceMark ? (p.priceUp ? '#e0564b' : '#2ec16b') : (p.warbond ? COL_WB : '#eaf6ff'));
        // % de valorização/desvalorização (mesma cor), à direita do título
        let pctStr = '';
        if (p.priceMark && p.prevPrice) {
          const r = Math.round(((p.price - p.prevPrice) / p.prevPrice) * 1000) / 10;
          const delta = Math.abs(p.price - p.prevPrice), sign = r >= 0 ? '+' : '−';
          pctStr = sign + Math.abs(r) + '% <span style="font-weight:600;opacity:.85;">($' + Number(p.prevPrice).toLocaleString() + ' ' + sign + ' $' + Number(delta).toLocaleString() + ')</span>';
        }
        const titleHtml = pctStr
          ? `<div style="display:flex;justify-content:space-between;gap:16px;font-weight:700;color:${titleCol};margin-bottom:4px;"><span>${title}</span><span>${pctStr}</span></div>`
          : `<div style="font-weight:700;color:${titleCol};margin-bottom:4px;">${title}</div>`;
        const endTxt = p.openEnded ? (p.gray ? '<span style="color:#9fc4dd">now</span>' : `<span style="color:${COL_NOW}">on sale now</span>`) : _rwxFmtDate(p.end);
        tip.innerHTML = titleHtml + `<div style="color:#9fc4dd;">${_rwxFmtDate(p.start)} &rarr; ${endTxt}</div><div style="color:#6b8da6;margin-top:3px;">${p.gray ? (p.price != null ? '$' + Number(p.price).toLocaleString() + ' value · no CCU sales' : 'no CCU sales') : (days + ' day' + (days !== 1 ? 's' : '') + (p.price != null ? ' · $' + Number(p.price).toLocaleString() + ' CCU' : ''))}</div>`;
        tip._own = 'c'; tip.style.display = 'block';
      });
      rc.addEventListener('mousemove', (e) => _rwxTipFollow(tip, e));
      rc.addEventListener('mouseleave', () => { if (tip._own === 'c') { tip.style.display = 'none'; tip._own = null; } });
    });
  }

  /* ----- armazenamento dos alertas de janela (localStorage) ----- */
  const RWX_CCU_ALERT_KEY = 'rwx_ccu_alerts';
  const RWX_CCU_FIRED_KEY = 'rwx_ccu_alert_fired';
  function rwxCcuAlertsLoad() { try { return JSON.parse(localStorage.getItem(RWX_CCU_ALERT_KEY) || '{}') || {}; } catch (e) { return {}; } }
  function rwxCcuAlertsSave(o) { try { localStorage.setItem(RWX_CCU_ALERT_KEY, JSON.stringify(o)); } catch (e) { } }
  // cfg normalizado: { window: bool (alerta de janelas), lead: dias, warbond: bool (CCU warbond em qualquer época) }.
  // compat: entradas antigas usavam { enabled, lead } — 'enabled' vira 'window'.
  // cfg: { anyCcu, warbond, window, lead }. anyCcu e warbond são alternáveis (mutuamente exclusivos).
  function rwxCcuAlertGet(ship) {
    const a = rwxCcuAlertsLoad(); const e = a[ship]; if (!e) return null;
    return { anyCcu: !!e.anyCcu, warbond: !!e.warbond, window: (e.window != null ? !!e.window : !!e.enabled), lead: e.lead || 14 };
  }
  function rwxCcuAlertSet(ship, cfg) {
    const a = rwxCcuAlertsLoad();
    if (cfg && (cfg.anyCcu || cfg.warbond || cfg.window)) a[ship] = { anyCcu: !!cfg.anyCcu, warbond: !!cfg.warbond, window: !!cfg.window, lead: cfg.lead || 14 };
    else delete a[ship];
    rwxCcuAlertsSave(a);
  }

  // ícones de sino (SVG): ligado (preenchido/âmbar) e desligado (contorno)
  const _rwxBellSvg = (on) => on
    ? '<svg width="16" height="16" viewBox="0 0 24 24" fill="#ffc24d" xmlns="http://www.w3.org/2000/svg"><path d="M12 22a2.2 2.2 0 0 0 2.2-2.2H9.8A2.2 2.2 0 0 0 12 22Zm6.5-6v-5c0-3.07-1.64-5.64-4.5-6.32V4a2 2 0 1 0-4 0v.68C7.15 5.36 5.5 7.92 5.5 11v5l-1.7 1.7V18.5h16.4v-.8L18.5 16Z"/></svg>'
    : '<svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="#7fa8c4" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" xmlns="http://www.w3.org/2000/svg"><path d="M18 8a6 6 0 1 0-12 0c0 7-3 9-3 9h18s-3-2-3-9"/><path d="M13.7 21a2 2 0 0 1-3.4 0"/></svg>';

  // monta a seção inteira (título + sino/menu + gráfico) e cuida da persistência do alerta
  function rwxBuildCcuSection(parent, shipName) {
    const box = document.createElement('div');
    Object.assign(box.style, { background: 'rgba(16, 32, 48, 0.5)', borderRadius: '6px', padding: '12px', borderLeft: '3px solid #36a6ff', marginTop: '12px' });
    const head = document.createElement('div');
    Object.assign(head.style, { position: 'relative', display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: '10px', margin: '0 0 10px 0' });
    const title = document.createElement('h4');
    Object.assign(title.style, { margin: '0', color: '#36a6ff', fontSize: '13px', fontWeight: 'bold', textTransform: 'uppercase' });
    title.textContent = 'CCU Availability History (' + shipName + ')';
    const bell = document.createElement('button');
    bell.type = 'button'; bell.title = 'Window alert'; bell.setAttribute('aria-label', 'Window alert');
    Object.assign(bell.style, { display: 'none', alignItems: 'center', justifyContent: 'center', width: '28px', height: '28px', flexShrink: '0', background: 'rgba(13,28,44,.6)', border: '1px solid rgba(64,169,255,.25)', borderRadius: '6px', cursor: 'pointer', padding: '0', lineHeight: '0', transition: 'all .2s' });
    const menu = document.createElement('div');
    // abre PARA CIMA (a seção de CCU costuma ficar no rodapé da janela; abrir p/ baixo cortava o menu)
    menu.style.cssText = 'position:absolute;bottom:calc(100% + 6px);top:auto;right:0;z-index:2147483647;display:none;width:234px;max-height:60vh;overflow-y:auto;background:#0d2033;border:1px solid rgba(64,169,255,0.4);border-radius:8px;box-shadow:0 -8px 24px rgba(0,0,0,0.5);padding:8px;font:12px Segoe UI,Arial,sans-serif;color:#dfeefb;';
    head.appendChild(title); head.appendChild(bell); head.appendChild(menu);
    box.appendChild(head);
    const body = document.createElement('div');
    body.style.cssText = 'color:#88c0d0;font-size:12px;font-family:Electrolize,Arial,sans-serif;';
    body.textContent = 'Loading CCU history…';
    box.appendChild(body);
    parent.appendChild(box);

    (async () => {
      const c = await _rwxCcuCompute(shipName);
      if (!c) { body.innerHTML = '<div style="text-align:center;padding:26px 10px;color:#6b8da6;">No CCU availability history recorded for this ship.</div>'; return; }
      rwxRenderCcuChart(body, c);
      // o sino aparece SEMPRE que há histórico de CCU, mesmo sem janelas recorrentes: o alerta de
      // warbond "qualquer época" independe das janelas.
      bell.style.display = 'flex';

      const hasWindows = c.windows.length > 0;
      const cfg0 = rwxCcuAlertGet(shipName) || { anyCcu: false, warbond: false, window: false, lead: 14 };
      let cur = { anyCcu: cfg0.anyCcu, warbond: cfg0.warbond, window: cfg0.window, lead: cfg0.lead };
      const paintBell = () => { const on = !!rwxCcuAlertGet(shipName); bell.innerHTML = _rwxBellSvg(on); bell.style.borderColor = on ? 'rgba(255,194,77,.6)' : 'rgba(64,169,255,.25)'; bell.style.background = on ? 'rgba(255,194,77,.12)' : 'rgba(13,28,44,.6)'; };
      paintBell();

      const winTxt = c.windows.map(w => RWX_MONTHS[w.m]).join(' · ');
      const leadOpts = [3, 7, 14, 30].map(d => `<option value="${d}"${d === cfg0.lead ? ' selected' : ''}>${d} days before</option>`).join('');
      // estilos do menu (hover das linhas + foco do select + checkbox custom) no padrão do projeto
      if (!document.getElementById('rwx-ccu-menu-style-v2')) {
        const st = document.createElement('style'); st.id = 'rwx-ccu-menu-style-v2';
        st.textContent =
          '.rwx-ccu-row:hover{background:rgba(64,169,255,0.12);}' +
          // checkbox custom (dark; marca em azul do projeto) — classe compartilhada janelas + warbond
          '.rwx-ccu-cb{appearance:none;-webkit-appearance:none;margin:0;width:16px;height:16px;flex-shrink:0;border:1px solid rgba(64,169,255,0.5);border-radius:4px;background:rgba(16,32,48,0.6);cursor:pointer;position:relative;transition:all .2s;}' +
          '.rwx-ccu-cb:hover{border-color:#40a9ff;}' +
          '.rwx-ccu-cb:checked{background:#40a9ff;border-color:#40a9ff;}' +
          '.rwx-ccu-cb:checked::after{content:"";position:absolute;left:5px;top:2px;width:3px;height:7px;border:solid #0a1420;border-width:0 2px 2px 0;transform:rotate(45deg);}' +
          // variante warbond: marca em verde (coerente com os preços/segmento/botão warbond)
          '.rwx-ccu-cb.wb{border-color:rgba(46,193,107,0.6);}' +
          '.rwx-ccu-cb.wb:hover{border-color:#2ec16b;}' +
          '.rwx-ccu-cb.wb:checked{background:#2ec16b;border-color:#2ec16b;}' +
          '.rwx-ccu-cb.wb:checked::after{border-color:#07210f;}' +
          // select custom (dark; seta própria via wrapper, sem a seta nativa clara)
          '#rwx-ccu-lead{appearance:none;-webkit-appearance:none;padding:4px 24px 4px 8px;background:rgba(16,32,48,0.6);color:#e0f3ff;border:1px solid rgba(64,169,255,0.3);border-radius:4px;font:12px Segoe UI,Arial,sans-serif;outline:none;cursor:pointer;transition:all .3s;}' +
          '#rwx-ccu-lead:hover,#rwx-ccu-lead:focus{border-color:#40a9ff;}' +
          '#rwx-ccu-lead option{background:#0d2033;color:#e0f3ff;}' +
          '.rwx-ccu-selwrap{position:relative;display:inline-flex;align-items:center;}' +
          '.rwx-ccu-selwrap::after{content:"";position:absolute;right:9px;top:50%;width:6px;height:6px;border:solid #88c0d0;border-width:0 1.5px 1.5px 0;transform:translateY(-70%) rotate(45deg);pointer-events:none;}';
        document.head.appendChild(st);
      }
      // seção de JANELAS (por último): só quando a nave tem janelas recorrentes detectadas
      const winSection = hasWindows ? `
        <div style="border-top:1px solid rgba(64,169,255,0.15);margin:6px 0;"></div>
        <label class="rwx-ccu-row" style="display:flex;align-items:center;gap:8px;padding:5px 6px;border-radius:5px;cursor:pointer;font-size:12px;color:#dfeefb;">
          <input type="checkbox" class="rwx-ccu-cb" id="rwx-ccu-en"${cfg0.window ? ' checked' : ''}>
          <span>Notify me before these windows</span>
        </label>
        <div style="display:flex;align-items:center;justify-content:space-between;gap:8px;padding:5px 6px;font-size:12px;color:#88c0d0;">
          <span>Lead time</span>
          <span class="rwx-ccu-selwrap"><select id="rwx-ccu-lead">${leadOpts}</select></span>
        </div>
        <div style="font-size:10px;color:#6b8da6;padding:4px 6px 2px;">Windows: <span style="color:#9fc4dd;">${winTxt}</span></div>` : '';
      // ordem pedida: 1) qualquer CCU  2) warbond  3) janelas. (1) e (2) são alternáveis.
      menu.innerHTML = `
        <div style="color:#40a9ff;font-weight:bold;text-transform:uppercase;font-size:10px;letter-spacing:1px;padding:2px 6px 8px;border-bottom:1px solid rgba(64,169,255,0.2);margin-bottom:6px;">CCU Alerts</div>
        <label class="rwx-ccu-row" style="display:flex;align-items:center;gap:8px;padding:5px 6px;border-radius:5px;cursor:pointer;font-size:12px;color:#dfeefb;">
          <input type="checkbox" class="rwx-ccu-cb" id="rwx-ccu-any"${cfg0.anyCcu ? ' checked' : ''}>
          <span>Any CCU alert <span style="color:#6b8da6;">(any time)</span></span>
        </label>
        <label class="rwx-ccu-row" style="display:flex;align-items:center;gap:8px;padding:5px 6px;border-radius:5px;cursor:pointer;font-size:12px;color:#dfeefb;">
          <input type="checkbox" class="rwx-ccu-cb wb" id="rwx-ccu-wb"${cfg0.warbond ? ' checked' : ''}>
          <span>Warbond CCU alert <span style="color:#6b8da6;">(any time)</span></span>
        </label>
        <div style="font-size:10px;color:#6b8da6;border-top:1px solid rgba(64,169,255,0.15);margin-top:4px;padding:8px 6px 2px;">
          Get a <span style="color:#40a9ff;font-weight:bold;">highlighted</span> alert when this ship goes on CCU — <b>any</b> availability, or <span style="color:#2ec16b;">warbond</span> price only. Pick one.
        </div>
        ${winSection}`;

      const anyEl = menu.querySelector('#rwx-ccu-any');
      const wbEl = menu.querySelector('#rwx-ccu-wb');
      const enEl = menu.querySelector('#rwx-ccu-en');     // null quando não há janelas
      const leadEl = menu.querySelector('#rwx-ccu-lead');
      const persist = () => {
        const anyOn = anyEl.checked, warbondOn = wbEl.checked;
        const windowOn = enEl ? enEl.checked : cur.window;
        const lead = leadEl ? (parseInt(leadEl.value, 10) || 14) : cur.lead;
        cur = { anyCcu: anyOn, warbond: warbondOn, window: windowOn, lead };
        rwxCcuAlertSet(shipName, (anyOn || warbondOn || windowOn) ? { anyCcu: anyOn, warbond: warbondOn, window: windowOn, lead } : null);
        paintBell();
      };
      // "qualquer CCU" já inclui warbond -> alternáveis: marcar um desmarca o outro
      anyEl.addEventListener('change', () => { if (anyEl.checked) wbEl.checked = false; persist(); });
      wbEl.addEventListener('change', () => { if (wbEl.checked) anyEl.checked = false; persist(); });
      if (enEl) enEl.addEventListener('change', persist);
      if (leadEl) leadEl.addEventListener('change', persist);

      let onDoc = null;
      const closeMenu = () => { menu.style.display = 'none'; if (onDoc) document.removeEventListener('click', onDoc, true); onDoc = null; };
      bell.addEventListener('click', (e) => {
        e.stopPropagation();
        if (menu.style.display === 'block') { closeMenu(); return; }
        menu.style.display = 'block';
        onDoc = (ev) => { if (!menu.contains(ev.target) && ev.target !== bell && !bell.contains(ev.target)) closeMenu(); };
        setTimeout(() => document.addEventListener('click', onDoc, true), 0);
      });
    })();
  }

  // verifica, em segundo plano, (a) janelas de CCU chegando e (b) warbond ativo em qualquer época,
  // disparando notificações
  async function rwxCheckCcuAlerts() {
    const ships = Object.keys(rwxCcuAlertsLoad()).filter(s => { const a = rwxCcuAlertGet(s); return a && (a.anyCcu || a.warbond || a.window); });
    if (!ships.length) return;
    let fired; try { fired = JSON.parse(localStorage.getItem(RWX_CCU_FIRED_KEY) || '{}') || {}; } catch (e) { fired = {}; }
    const now = new Date(); let any = false;
    for (const ship of ships) {
      const cfg = rwxCcuAlertGet(ship); if (!cfg) continue;
      const c = await _rwxCcuCompute(ship);
      if (!c) continue;

      // ---- (a) alerta de JANELAS (antes da época recorrente) ----
      if (cfg.window && c.windows.length) {
        const lead = cfg.lead || 14;
        for (const w of c.windows) {
          const sM = _rwxMonthOf(w.minStart), sD = _rwxDayOf(w.minStart), eM = _rwxMonthOf(w.maxEnd), eD = _rwxDayOf(w.maxEnd);
          const mk = (y) => { let s = new Date(y, sM, sD), e = new Date(y, eM, eD); if (e < s) e = new Date(y + 1, eM, eD); return [s, e]; };
          let [start, end] = mk(now.getFullYear());
          if (end < now) { [start, end] = mk(now.getFullYear() + 1); } // janela deste ano já passou -> próxima
          const daysToStart = Math.ceil((start - now) / 86400000);
          const inWin = now >= start && now <= end;
          if (!(inWin || (daysToStart >= 0 && daysToStart <= lead))) continue;
          const key = ship + '|' + w.m + '|' + start.getFullYear();
          if (fired[key]) continue; // já avisado para esta ocorrência
          const when = inWin ? 'Open now' : ('In ' + daysToStart + ' day' + (daysToStart !== 1 ? 's' : ''));
          const lines = [
            `<div class="rwx-ntf-row"><span class="rwx-ntf-k">Window</span><span class="rwx-ntf-v"><b>${RWX_MONTHS[w.m]}</b> · ${_rwxMd(w.minStart)}–${_rwxMd(w.maxEnd)}</span></div>`,
            `<div class="rwx-ntf-row"><span class="rwx-ntf-k">Starts</span><span class="rwx-ntf-v"><b>${when}</b></span></div>`,
            `<div class="rwx-ntf-row"><span style="color:#9fd0ec;">Watch for a possible CCU sale</span></div>`
          ];
          if (typeof showPriceNotification === 'function') { showPriceNotification(ship, lines, ship, { subtitle: 'CCU window alert', accent: '#ffc24d', tag: 'CCU', tagColor: '#ffc24d' }); any = true; }
          fired[key] = Date.now();
        }
      }

      // ---- (b) alerta de QUALQUER CCU "qualquer época": nave atualmente disponível na CCU (segmento aberto, warbond ou não) ----
      if (cfg.anyCcu) {
        const activeAny = (c.periods || []).find(p => p && p.openEnded && !p.gray);
        if (activeAny) {
          const key = ship + '|ANY|' + (activeAny.start || ''); // dedup por ocorrência
          if (!fired[key]) {
            const isWb = !!activeAny.warbond;
            const ccuCents = (activeAny.price != null) ? Math.round(activeAny.price * 100) : null;
            const msrpCents = (_rwxPriceFor(ship) && _rwxPriceFor(ship).msrp != null) ? _rwxPriceFor(ship).msrp : null;
            const priceTxt = (activeAny.price != null) ? ('$' + Number(activeAny.price).toLocaleString() + (isWb ? ' (warbond)' : '')) : '—';
            const lines = [
              `<div class="rwx-ntf-row"><span class="rwx-ntf-k">CCU</span><span class="rwx-ntf-v"><b style="color:#40a9ff;">Available now</b></span></div>`,
              `<div class="rwx-ntf-row"><span class="rwx-ntf-k">CCU price</span><span class="rwx-ntf-v">${priceTxt}</span></div>`,
              `<div class="rwx-ntf-row"><span style="color:#9fd0ec;">Available on CCU — grab it while it lasts</span></div>`
            ];
            if (typeof showPriceNotification === 'function') {
              showPriceNotification(ship, lines, ship, { subtitle: 'CCU available', accent: '#40a9ff', tag: 'CCU', tagColor: '#40a9ff', highlight: true, ccuWarbond: ccuCents, ccuMsrp: msrpCents });
              any = true;
            }
            fired[key] = Date.now();
          }
        }
      }

      // ---- (c) alerta de WARBOND "qualquer época": nave atualmente em CCU warbond (segmento aberto) ----
      if (cfg.warbond) {
        const activeWb = (c.periods || []).find(p => p && p.warbond && p.openEnded && !p.gray);
        if (activeWb) {
          const key = ship + '|WB|' + (activeWb.start || ''); // dedup por ocorrência (início do warbond)
          if (!fired[key]) {
            // preços de CCU estão em DÓLARES inteiros; a tabela de CCUs espera CENTAVOS
            const wbCents = (activeWb.price != null) ? Math.round(activeWb.price * 100) : null;
            const msrpCents = (_rwxPriceFor(ship) && _rwxPriceFor(ship).msrp != null) ? _rwxPriceFor(ship).msrp : null;
            const priceTxt = (activeWb.price != null) ? ('$' + Number(activeWb.price).toLocaleString()) : '—';
            const lines = [
              `<div class="rwx-ntf-row"><span class="rwx-ntf-k">Warbond</span><span class="rwx-ntf-v"><b style="color:#2ec16b;">Available now</b></span></div>`,
              `<div class="rwx-ntf-row"><span class="rwx-ntf-k">CCU price</span><span class="rwx-ntf-v">${priceTxt}</span></div>`,
              `<div class="rwx-ntf-row"><span style="color:#9fd0ec;">On CCU at the warbond price — grab it while it lasts</span></div>`
            ];
            if (typeof showPriceNotification === 'function') {
              showPriceNotification(ship, lines, ship, { subtitle: 'Warbond CCU available', accent: '#2ec16b', tag: 'WARBOND', tagColor: '#2ec16b', highlight: true, ccuWarbond: wbCents, ccuMsrp: msrpCents });
              any = true;
            }
            fired[key] = Date.now();
          }
        }
      }
    }
    try { localStorage.setItem(RWX_CCU_FIRED_KEY, JSON.stringify(fired)); } catch (e) { }
    if (any && typeof playNotifSound === 'function') playNotifSound();
  }

/* ===== Sistema de notificações persistentes ===== */
  // chave sem "cache" no nome: protegida da limpeza de quota
  const NOTIF_STORE_KEY = 'rwx_pending_notifications';
  const NOTIF_BOTTOM_MARGIN = 20; // respiro até a borda inferior da janela (px)
  let notifItems = [];

  function loadNotifStore() {
    try { notifItems = JSON.parse(localStorage.getItem(NOTIF_STORE_KEY) || '[]'); }
    catch (e) { notifItems = []; }
  }

  function saveNotifStore() {
    try { localStorage.setItem(NOTIF_STORE_KEY, JSON.stringify(notifItems)); }
    catch (e) { console.warn('Error saving notifications:', e); }
  }

  // Bipe duplo via Web Audio (sem arquivo externo)
  function playNotifSound() {
    try {
      const ctx = new (window.AudioContext || window.webkitAudioContext)();
      const beep = (freq, t0) => {
        const o = ctx.createOscillator();
        const g = ctx.createGain();
        o.type = 'sine';
        o.frequency.value = freq;
        g.gain.setValueAtTime(0.0001, ctx.currentTime + t0);
        g.gain.exponentialRampToValueAtTime(0.18, ctx.currentTime + t0 + 0.02);
        g.gain.exponentialRampToValueAtTime(0.0001, ctx.currentTime + t0 + 0.35);
        o.connect(g); g.connect(ctx.destination);
        o.start(ctx.currentTime + t0); o.stop(ctx.currentTime + t0 + 0.4);
      };
      const play = () => { beep(880, 0); beep(1174.66, 0.18); };
      if (ctx.state === 'suspended') {
        // política de autoplay do navegador: toca na primeira interação do usuário
        const resume = () => ctx.resume().then(play);
        document.addEventListener('pointerdown', resume, { once: true });
        document.addEventListener('keydown', resume, { once: true });
      } else {
        play();
      }
    } catch (e) { /* áudio indisponível: segue sem som */ }
  }

  // Adiciona uma notificação à fila persistente (opts: subtitle, accent, tag, tagColor)
  function showPriceNotification(titleText, lines, shipName, opts = {}) {
    notifItems.push({
      id: Date.now() + Math.random(),
      title: titleText, lines, ship: shipName || null,
      subtitle: opts.subtitle || null,
      accent: opts.accent || null,
      tag: opts.tag || null,
      tagColor: opts.tagColor || null,
      highlight: !!opts.highlight, // destaque (borda/brilho reforçados) p/ alertas importantes (ex.: warbond)
      ccuWarbond: (opts.ccuWarbond != null) ? opts.ccuWarbond : null, // preço warbond (centavos) p/ a tabela de CCUs
      ccuMsrp: (opts.ccuMsrp != null) ? opts.ccuMsrp : null,          // preço padrão (centavos)
      ts: Date.now()
    });
    saveNotifStore();
    renderNotifications();
  }

  // Tempo relativo curto para o rodapé da notificação
  function rwxTimeAgo(ts) {
    if (!ts) return '';
    const s = Math.max(0, Math.floor((Date.now() - ts) / 1000));
    if (s < 60) return 'just now';
    const m = Math.floor(s / 60); if (m < 60) return m + 'm ago';
    const h = Math.floor(m / 60); if (h < 24) return h + 'h ago';
    return Math.floor(h / 24) + 'd ago';
  }

  function dismissNotification(id) {
    notifItems = notifItems.filter(n => n.id !== id);
    saveNotifStore();
    renderNotifications();
  }

  // anima o cartão saindo e só então remove do modelo (evita disparo duplo)
  function animateOutAndDismiss(box, id) {
    if (box.dataset.leaving) return;
    box.dataset.leaving = '1';
    box.classList.add('rwx-ntf-leaving');
    let done = false;
    const finish = () => { if (done) return; done = true; dismissNotification(id); };
    box.addEventListener('animationend', finish, { once: true });
    setTimeout(finish, 400); // fallback caso animationend não dispare
  }

  function dismissAllNotifications() {
    const c = document.getElementById('rwx-price-notifications');
    const cards = c ? c.querySelectorAll('.rwx-ntf-card') : [];
    if (!cards.length) { notifItems = []; saveNotifStore(); renderNotifications(); return; }
    // saída escalonada (cada cartão um pouco depois do anterior)
    cards.forEach((card, i) => {
      card.style.animationDelay = (i * 45) + 'ms';
      card.classList.add('rwx-ntf-leaving');
    });
    let done = false;
    const finish = () => { if (done) return; done = true; notifItems = []; saveNotifStore(); renderNotifications(); };
    setTimeout(finish, 320 + cards.length * 45);
  }

  // Abre o viewer e filtra pela nave da notificação clicada
  async function focusShipInViewer(shipNames) {
    // aceita uma nave (string) ou várias (array) — junta por vírgula para a busca múltipla
    const value = Array.isArray(shipNames) ? shipNames.filter(Boolean).join(', ') : shipNames;
    if (!value) return;
    try {
      // abre o viewer se estiver fechado (instantâneo quando pré-carregado)
      if (overlay.style.display !== 'block') await loadShips();
      if (activeFocusFilter) {
        // limpa os demais filtros (WB, favoritos, fabricante, tipo, status) e busca pela(s) nave(s)
        activeFocusFilter(value);
        const si = document.getElementById('search-input');
        if (si) si.focus();
      } else {
        const si = document.getElementById('search-input');
        if (si) {
          si.value = value;
          si.dispatchEvent(new Event('input', { bubbles: true }));
          si.focus();
        }
      }
    } catch (e) {
      console.warn('⚠️ Erro ao focar nave(s) da notificação:', e.message);
    }
  }

  // Renderiza a fila: cabeçalho + cartões até preencher a altura + contador do excedente
  // Monta a tabela de CCUs de uma notificação de warbond: naves com preço padrão abaixo do
  // warbond da nave notificada, mostrando custo (warbond − preço) e economia %. Linha clicável.
  function _rwxBuildCcuTable(n) {
    if (n.ccuWarbond == null || !n.ship) return null;
    const sources = _rwxCcuSources(n.ship, n.ccuWarbond, 10);
    if (!sources || !sources.length) return null; // preços não carregaram ou nenhuma nave abaixo
    const W = n.ccuWarbond, MSRP = (n.ccuMsrp != null) ? n.ccuMsrp : null;
    const money = c => '$' + (c / 100).toFixed(2);
    const esc = s => String(s == null ? '' : s).replace(/[&<>"]/g, ch => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[ch]));
    const wrap = document.createElement('div');
    wrap.className = 'rwx-ntf-ccu';
    const rowsHtml = sources.map(s => {
      const cost = W - s.msrp;
      const pct = (MSRP != null && MSRP > s.msrp) ? Math.round((MSRP - W) / (MSRP - s.msrp) * 100) : null;
      // seta desenhada em SVG (alinhada ao texto; glifos de fonte deformavam/desalinhavam)
      const arrow = `<svg width="11" height="7" viewBox="0 0 11 7" style="vertical-align:middle;margin:0 3px;position:relative;top:-1px;" xmlns="http://www.w3.org/2000/svg"><path d="M0.5 3.5H8.5M6.5 1L9.5 3.5L6.5 6" fill="none" stroke="#6b8da6" stroke-width="1.1" stroke-linecap="round" stroke-linejoin="round"/></svg>`;
      return `<div class="rwx-ccu-r" data-ship="${esc(s.name)}">` +
        `<span class="rwx-ccu-nm"><b>${esc(s.name)}</b><em>${money(s.msrp)}${arrow}${money(W)}</em></span>` +
        `<span class="rwx-ccu-ct">${money(cost)}</span>` +
        `<span class="rwx-ccu-pc">${pct != null ? '−' + pct + '%' : '—'}</span></div>`;
    }).join('');
    wrap.innerHTML =
      `<div class="rwx-ccu-h"><span class="h1">CCU from a cheaper ship</span><span class="h2">Cost</span><span class="h3">Save</span></div>` +
      `<div class="rwx-ccu-scroll">${rowsHtml}</div>`;
    // alinha o cabeçalho (fora do scroll) com as linhas (dentro): compensa a largura do scrollbar
    requestAnimationFrame(() => {
      const sc = wrap.querySelector('.rwx-ccu-scroll'), head = wrap.querySelector('.rwx-ccu-h');
      if (sc && head) head.style.paddingRight = (4 + (sc.offsetWidth - sc.clientWidth)) + 'px';
    });
    // cada linha abre a CCU: From = nave da linha (esquerda), To = nave notificada em warbond (direita)
    wrap.querySelectorAll('.rwx-ccu-r').forEach(r => {
      const src = r.getAttribute('data-ship');
      r.title = `Open CCU: ${src} → ${n.ship} (warbond)`;
      r.onclick = (ev) => { ev.stopPropagation(); rwxOpenUpgradesCCU(n.ship, src); };
    });
    return wrap;
  }

  function renderNotifications() {
    let c = document.getElementById('rwx-price-notifications');
    if (!notifItems.length) { if (c) c.remove(); return; }

    // injeta o estilo das notificações uma vez (cartões translúcidos / frosted glass)
    if (!document.getElementById('rwx-notif-styles')) {
      const ns = document.createElement('style');
      ns.id = 'rwx-notif-styles';
      ns.textContent = `
        /* mesma fonte da tabela/modal (senão herda a fonte da página da RSI) */
        #rwx-price-notifications, #rwx-price-notifications *{ font-family:"Electrolize", Arial, sans-serif !important; }
        #rwx-price-notifications .rwx-ntf-head{ display:flex; justify-content:space-between; align-items:center;
          background:rgba(20,52,82,.72); -webkit-backdrop-filter:blur(2px); backdrop-filter:blur(2px);
          border:1px solid rgba(64,169,255,.45); border-radius:8px; padding:8px 12px; color:#e0f3ff; font-size:12px; }
        #rwx-price-notifications .rwx-ntf-htitle{ display:flex; align-items:center; gap:7px; font-weight:800; color:#9fd0ec; letter-spacing:.3px; }
        #rwx-price-notifications .rwx-ntf-logo{ flex-shrink:0; display:block; }
        #rwx-price-notifications .rwx-ntf-dismiss{ background:none; border:1px solid rgba(64,169,255,.4); border-radius:5px;
          color:#88c0d0; cursor:pointer; font-size:11px; padding:3px 8px; }
        #rwx-price-notifications .rwx-ntf-dismiss:hover{ color:#ff5252; border-color:#ff5252; }
        #rwx-price-notifications .rwx-ntf-card{ background:rgba(13,28,44,.78); -webkit-backdrop-filter:blur(2px); backdrop-filter:blur(2px);
          border:1px solid rgba(64,169,255,.28); border-left:3px solid var(--rwx-ntf-accent,#40a9ff); border-radius:8px;
          box-shadow:0 2px 6px rgba(0,0,0,.28); padding:9px 11px; color:#dfeefb; position:relative; cursor:pointer;
          transition:box-shadow .15s, border-color .15s; }
        #rwx-price-notifications .rwx-ntf-card:hover{ border-color:#7dd3ff; box-shadow:0 0 14px rgba(64,169,255,.45); }
        /* alerta destacado (ex.: warbond): borda na cor do accent + brilho pulsante suave */
        #rwx-price-notifications .rwx-ntf-hl{ border-color:var(--rwx-ntf-accent,#2ec16b); border-left-width:4px;
          background:rgba(20,44,34,.82); animation:rwxNtfPulse 1.8s ease-in-out infinite; }
        #rwx-price-notifications .rwx-ntf-hl:hover{ border-color:var(--rwx-ntf-accent,#2ec16b); }
        @keyframes rwxNtfPulse { 0%,100%{ box-shadow:0 2px 6px rgba(0,0,0,.28), 0 0 0 rgba(46,193,107,0); }
          50%{ box-shadow:0 2px 6px rgba(0,0,0,.28), 0 0 16px var(--rwx-ntf-accent,#2ec16b); } }
        #rwx-price-notifications .rwx-ntf-top{ display:flex; align-items:center; gap:7px; padding-right:18px; }
        #rwx-price-notifications .rwx-ntf-dot{ width:8px; height:8px; border-radius:50%; flex-shrink:0;
          background:var(--rwx-ntf-accent,#40a9ff); box-shadow:0 0 6px var(--rwx-ntf-accent,#40a9ff); }
        #rwx-price-notifications .rwx-ntf-name{ font-size:13px; font-weight:700; color:#eaf6ff; line-height:1.2; }
        #rwx-price-notifications .rwx-ntf-sub{ font-size:10px; color:#7fa8c4; margin:2px 0 0 15px; }
        #rwx-price-notifications .rwx-ntf-body{ margin-top:7px; display:flex; flex-direction:column; gap:3px; }
        #rwx-price-notifications .rwx-ntf-row{ display:flex; justify-content:space-between; gap:8px; font-size:11.5px; }
        #rwx-price-notifications .rwx-ntf-k{ color:#88a7bf; }
        #rwx-price-notifications .rwx-ntf-v{ color:#dfeefb; text-align:right; }
        #rwx-price-notifications .rwx-ntf-foot{ margin-top:7px; display:flex; justify-content:space-between; align-items:center; font-size:9.5px; color:#6b8da6; }
        #rwx-price-notifications .rwx-ntf-tag{ font-size:9px; font-weight:800; text-transform:uppercase; letter-spacing:.5px; padding:1px 6px; border-radius:4px; cursor:pointer; transition:filter .15s, box-shadow .15s; }
        #rwx-price-notifications .rwx-ntf-tag:hover{ filter:brightness(1.35); box-shadow:0 0 8px currentColor; }
        /* tabela de CCUs (naves abaixo do warbond, de onde pegar a CCU) */
        #rwx-price-notifications .rwx-ntf-ccu{ margin-top:8px; border-top:1px solid rgba(64,169,255,.15); padding-top:6px; }
        #rwx-price-notifications .rwx-ccu-h{ display:flex; align-items:center; gap:4px; font-size:8.5px; text-transform:uppercase; letter-spacing:.4px; color:#6b8da6; padding:0 4px 4px; }
        #rwx-price-notifications .rwx-ccu-h .h1{ flex:1; min-width:0; }
        #rwx-price-notifications .rwx-ccu-h .h2{ width:56px; text-align:right; }
        #rwx-price-notifications .rwx-ccu-h .h3{ width:40px; text-align:right; }
        #rwx-price-notifications .rwx-ccu-scroll{ max-height:84px; overflow-y:auto; scrollbar-width:thin; scrollbar-color:rgba(64,169,255,0.4) transparent; }
        #rwx-price-notifications .rwx-ccu-scroll::-webkit-scrollbar{ width:6px; }
        #rwx-price-notifications .rwx-ccu-scroll::-webkit-scrollbar-track{ background:transparent; }
        #rwx-price-notifications .rwx-ccu-scroll::-webkit-scrollbar-thumb{ background:rgba(64,169,255,0.35); border-radius:3px; }
        #rwx-price-notifications .rwx-ccu-scroll::-webkit-scrollbar-thumb:hover{ background:rgba(64,169,255,0.6); }
        #rwx-price-notifications .rwx-ccu-r{ display:flex; align-items:center; gap:4px; padding:2px 4px; border-radius:5px; cursor:pointer; transition:background .15s; }
        #rwx-price-notifications .rwx-ccu-r:hover{ background:rgba(64,169,255,0.12); }
        #rwx-price-notifications .rwx-ccu-nm{ flex:1; min-width:0; display:flex; flex-direction:column; }
        #rwx-price-notifications .rwx-ccu-nm b{ font-size:11px; font-weight:600; color:#dfeefb; line-height:1.15; white-space:nowrap; overflow:hidden; text-overflow:ellipsis; }
        #rwx-price-notifications .rwx-ccu-nm em{ font-style:normal; font-size:8.5px; font-weight:400; color:#6b8da6; margin-top:1px; }
        #rwx-price-notifications .rwx-ccu-ct{ width:56px; text-align:right; font-size:11px; font-weight:700; color:#eaf6ff; white-space:nowrap; }
        #rwx-price-notifications .rwx-ccu-pc{ width:40px; text-align:right; font-size:10.5px; font-weight:700; color:#2ec16b; }
        #rwx-price-notifications .rwx-ntf-close{ position:absolute; top:6px; right:8px; background:none; border:none; color:#88c0d0; cursor:pointer; font-size:12px; padding:2px; line-height:1; }
        #rwx-price-notifications .rwx-ntf-close:hover{ color:#ff5252; }
        #rwx-price-notifications .rwx-ntf-more{ text-align:center; color:#88c0d0; font-size:11px; padding:4px;
          background:rgba(13,28,44,.6); -webkit-backdrop-filter:blur(6px); backdrop-filter:blur(6px); border-radius:6px; }
        /* animação de saída ao remover uma ou todas as notificações */
        @keyframes rwxNtfOut { to { opacity:0; transform:translateX(42px) scale(.96); } }
        #rwx-price-notifications .rwx-ntf-leaving{ animation:rwxNtfOut .28s ease forwards; pointer-events:none; overflow:hidden; }
      `;
      document.head.appendChild(ns);
    }

    if (!c) {
      c = document.createElement('div');
      c.id = 'rwx-price-notifications';
      Object.assign(c.style, {
        position: 'fixed', top: '20px', right: '20px', zIndex: '1000000',
        display: 'flex', flexDirection: 'column', gap: '8px',
        width: '340px', overflow: 'hidden' // sem barra de rolagem
      });
      document.body.appendChild(c);
      rwxInstallGlobalTips(c); // tooltips personalizadas nas notificações
    }
    c.innerHTML = '';

    // cabeçalho translúcido: contador + limpar todas
    const head = document.createElement('div');
    head.className = 'rwx-ntf-head';
    // tooltip informando a origem (extensão) + dica de clique para filtrar todas
    head.title = 'Price alerts detected by the RWX Ship Viewer extension — click to filter all these ships in the viewer';
    // logo da extensão (mesmo ícone do botão flutuante) à esquerda do contador
    const logoSvg = `<svg class="rwx-ntf-logo" width="16" height="16" viewBox="0 0 24 24"><path fill="#40a9ff" d="M11.26 1a.5.5 0 0 0-.494.423l-.406 2.513a.5.5 0 0 1-.306.386l-1.426.585a.505.505 0 0 0-.304.555l.32 1.804a.5.5 0 0 1-.247.523L2.258 11.21a.506.506 0 0 0-.088.82l2.017 1.791c.121.108.286.15.444.114l2.763-.638a.502.502 0 0 1 .61.543l-.862 8.603c-.058.578.74.78.961.244L8.88 20.8a.5.5 0 0 1 .463-.31h5.314a.5.5 0 0 1 .463.31l.777 1.887c.22.536 1.02.334.961-.244l-.862-8.603a.502.502 0 0 1 .61-.543l2.763.638a.5.5 0 0 0 .444-.114l2.017-1.792a.506.506 0 0 0-.088-.82L15.603 7.79a.5.5 0 0 1-.247-.523l.32-1.804a.505.505 0 0 0-.304-.555l-1.426-.585a.5.5 0 0 1-.306-.386l-.406-2.513A.5.5 0 0 0 12.74 1zm1.97 13.968c.24 0 .446.171.492.408l.525 2.727c.06.312-.177.6-.492.6h-3.51a.503.503 0 0 1-.492-.6l.525-2.727a.5.5 0 0 1 .492-.408z"/></svg>`;
    head.innerHTML = `<span class="rwx-ntf-htitle">${logoSvg}${notifItems.length} price alert${notifItems.length > 1 ? 's' : ''}</span>`;
    const dismissAllBtn = document.createElement('button');
    dismissAllBtn.className = 'rwx-ntf-dismiss';
    dismissAllBtn.textContent = 'Dismiss all ✖';
    // evita que o clique em "Dismiss all" dispare o filtro do cabeçalho
    dismissAllBtn.onclick = (ev) => { ev.stopPropagation(); dismissAllNotifications(); };
    head.appendChild(dismissAllBtn);

    // clicar no cabeçalho filtra todas as naves notificadas (termos separados por vírgula)
    const notifiedShips = [...new Set(
      notifItems.map(n => n.ship || (n.title || '').replace(/^[^\w]*\s*/, '')).filter(Boolean)
    )];
    if (notifiedShips.length) {
      head.style.cursor = 'pointer';
      head.onclick = () => focusShipInViewer(notifiedShips);
    }
    c.appendChild(head);

    // rótulo do excedente (criado antes para entrar no cálculo de altura)
    const more = document.createElement('div');
    more.className = 'rwx-ntf-more';
    more.style.display = 'none';
    c.appendChild(more);

    // renderiza do mais recente para o mais antigo, até preencher a altura da janela
    const maxHeight = window.innerHeight - NOTIF_BOTTOM_MARGIN;
    const queue = [...notifItems].reverse(); // mais recentes primeiro
    let shown = 0;

    for (const n of queue) {
      const box = document.createElement('div');
      box.className = 'rwx-ntf-card' + (n.highlight ? ' rwx-ntf-hl' : '');
      if (n.accent) box.style.setProperty('--rwx-ntf-accent', n.accent);

      // badge de categoria (tag) colorido pela natureza da mudança
      const tagHtml = n.tag
        ? `<span class="rwx-ntf-tag" style="color:${n.tagColor || '#40a9ff'}; background:${(n.tagColor || '#40a9ff')}22; border:1px solid ${(n.tagColor || '#40a9ff')}55;">${n.tag}</span>`
        : '<span></span>';
      const bodyHtml = (n.lines || []).join('');

      box.innerHTML =
        `<button class="rwx-ntf-close">✖</button>` +
        `<div class="rwx-ntf-top"><span class="rwx-ntf-dot"></span><span class="rwx-ntf-name">${n.title}</span></div>` +
        (n.subtitle ? `<div class="rwx-ntf-sub">${n.subtitle}</div>` : '') +
        (bodyHtml ? `<div class="rwx-ntf-body">${bodyHtml}</div>` : '') +
        `<div class="rwx-ntf-foot">${tagHtml}<span>${rwxTimeAgo(n.ts)}</span></div>`;

      // clique no cartão abre o viewer focando a nave (fallback: título, sem emoji residual)
      const shipName = n.ship || (n.title || '').replace(/^[^\w]*\s*/, '');
      if (shipName) {
        box.title = `Open viewer: ${shipName}`;
        box.onclick = () => focusShipInViewer(shipName);
      }
      box.querySelector('.rwx-ntf-close').onclick = (ev) => { ev.stopPropagation(); animateOutAndDismiss(box, n.id); };

      // a tag (WARBOND / ENDED / PRICE UP…) vira botão: abre o RSI Upgrades filtrando a nave
      const tagEl = box.querySelector('.rwx-ntf-tag');
      if (tagEl && shipName) {
        tagEl.title = `Open RSI Upgrades: ${shipName}`;
        tagEl.onclick = (ev) => { ev.stopPropagation(); rwxOpenUpgradesForShip(shipName); };
      }

      // tabela de CCUs (abaixo de Savings, antes do rodapé) nas notificações de warbond
      const ccuTbl = _rwxBuildCcuTable(n);
      if (ccuTbl) { const footEl = box.querySelector('.rwx-ntf-foot'); box.insertBefore(ccuTbl, footEl); }

      // insere antes do rótulo "+N more…" e mede se ainda cabe na janela
      c.insertBefore(box, more);
      if (c.getBoundingClientRect().bottom > maxHeight) {
        box.remove(); // estourou a altura: descarta e para
        break;
      }
      shown++;
    }

    // excedente que não coube na tela
    const hidden = notifItems.length - shown;
    if (hidden > 0) {
      more.textContent = `+ ${hidden} more…`;
      more.style.display = 'block';
      // garante que o próprio rótulo não ultrapasse a borda
      if (c.getBoundingClientRect().bottom > maxHeight && shown > 0) {
        c.children[c.children.length - 2].remove(); // remove o último cartão para abrir espaço
        more.textContent = `+ ${hidden + 1} more…`;
      }
    }

    // ao redimensionar a janela, reaproveita o espaço (recalcula uma vez por evento)
    if (!window.__rwxNotifResizeHooked) {
      window.__rwxNotifResizeHooked = true;
      let t = null;
      window.addEventListener('resize', () => {
        clearTimeout(t);
        t = setTimeout(() => { if (notifItems.length) renderNotifications(); }, 200);
      });
    }
  }

  // Compara os mapas de preços e notifica as diferenças (antes → agora), com conteúdo rico
  function notifyPriceChanges(oldMap, newMap) {
    if (!oldMap) return;
    let changed = 0;
    const fmt = v => v == null ? '—' : `$${(v / 100).toFixed(2)}`;
    // transição "X → Y": X na cor padrão (claro) e "seta + Y" coloridos. Setas: ⬊ cai / ⬈ sobe.
    const tv = (fromV, toV, arrow, col) =>
      `${fmt(fromV)} <span style="color:${col};font-weight:700;white-space:nowrap;">${arrow} ${fmt(toV)}</span>`;
    const row = (k, html) => `<div class="rwx-ntf-row"><span class="rwx-ntf-k">${k}</span><span class="rwx-ntf-v">${html}</span></div>`;

    for (const [name, nu] of Object.entries(newMap)) {
      const old = oldMap[name];
      const lines = [];
      let accent = '#40a9ff', tag = null, tagColor = null;
      let ccu = null; // {warbond, msrp} em centavos -> habilita a tabela de CCUs na notificação

      // metadados (fabricante / tipo) a partir da lista de naves carregada
      const shipObj = (allShips || []).find(s => s.name === name);
      const manu = shipObj?.manufacturer?.name || '';
      const type = shipObj?.type ? capitalizeFirstLetter(shipObj.type) : '';
      const subtitle = [manu, type].filter(Boolean).join(' · ');

      const savingsRow = () => row('Savings', `<b style="color:#2ec16b">− ${fmt(nu.msrp - nu.warbond)}</b>`);
      const hasDiscount = nu.warbond != null && nu.msrp != null && nu.msrp > nu.warbond;

      if (!old) {
        // nave que não existia no mapa anterior
        if (nu.warbondAvailable && hasDiscount) {
          // já entra com warbond ativo: padrão ⬊ warbond (verde) + economia
          lines.push(row('Warbond', tv(nu.msrp, nu.warbond, '⬊', '#2ec16b')));
          lines.push(savingsRow());
          lines.push(`<div class="rwx-ntf-row"><span style="color:#00ff6a;font-weight:700;">⬤ Warbond available now</span></div>`);
          accent = '#00ff6a'; tag = 'Warbond'; tagColor = '#00ff6a'; ccu = { warbond: nu.warbond, msrp: nu.msrp };
        } else {
          lines.push(row('Price', `<b>${fmt(nu.msrp)}</b>`));
          if (nu.warbond != null) lines.push(row('Warbond', `<b>${fmt(nu.warbond)}</b>`));
          accent = '#40a9ff'; tag = 'New'; tagColor = '#40a9ff';
        }
      } else if (!old.warbondAvailable && nu.warbondAvailable) {
        // WARBOND DISPONÍVEL AGORA: padrão ⬊ warbond (padrão branco, warbond verde) + economia
        if (nu.msrp != null && nu.warbond != null) {
          lines.push(row('Warbond', tv(nu.msrp, nu.warbond, '⬊', '#2ec16b')));
          if (hasDiscount) lines.push(savingsRow());
        } else if (nu.warbond != null) {
          lines.push(row('Warbond', `<b style="color:#2ec16b">${fmt(nu.warbond)}</b>`));
        }
        lines.push(`<div class="rwx-ntf-row"><span style="color:#00ff6a;font-weight:700;">⬤ Warbond available now</span></div>`);
        accent = '#00ff6a'; tag = 'Warbond'; tagColor = '#00ff6a';
        if (hasDiscount) ccu = { warbond: nu.warbond, msrp: nu.msrp };
      } else if (old.warbondAvailable && !nu.warbondAvailable) {
        // WARBOND ENCERROU: warbond ⬈ padrão (volta ao normal). NÃO é aumento real -> âmbar, não vermelho.
        if (old.warbond != null && nu.msrp != null) {
          lines.push(row('Warbond', tv(old.warbond, nu.msrp, '⬈', '#ffa726')));
        } else {
          lines.push(row('Price', `<b>${fmt(nu.msrp)}</b>`));
        }
        lines.push(`<div class="rwx-ntf-row"><span style="color:#ffa726;font-weight:700;">Warbond offer ended</span></div>`);
        accent = '#ffa726'; tag = 'Ended'; tagColor = '#ffa726';
      } else if (old.msrp !== nu.msrp && (old.msrp || nu.msrp)) {
        // MUDANÇA REAL DO PREÇO PADRÃO (sem warbond): PRICE UP (vermelho) / PRICE DOWN (verde)
        const up = nu.msrp > old.msrp;
        const col = up ? '#e0564b' : '#2ec16b';
        lines.push(row('Price', tv(old.msrp, nu.msrp, up ? '⬈' : '⬊', col)));
        accent = col; tag = up ? 'Price up' : 'Price down'; tagColor = col;
        if (hasDiscount) lines.push(savingsRow());
      } else if (old.warbond !== nu.warbond && (old.warbond || nu.warbond) && nu.warbondAvailable) {
        // o PREÇO do warbond mudou enquanto segue disponível
        const up = (nu.warbond || 0) > (old.warbond || 0);
        const col = up ? '#e0564b' : '#2ec16b';
        lines.push(row('Warbond', tv(old.warbond, nu.warbond, up ? '⬈' : '⬊', col)));
        if (hasDiscount) lines.push(savingsRow());
        accent = '#00ff6a'; tag = 'Warbond'; tagColor = '#00ff6a';
        if (hasDiscount) ccu = { warbond: nu.warbond, msrp: nu.msrp };
      }

      if (lines.length) { showPriceNotification(name, lines, name, { subtitle, accent, tag, tagColor, ccuWarbond: ccu && ccu.warbond, ccuMsrp: ccu && ccu.msrp }); changed++; }
    }
    // um único alerta sonoro por lote (não dezenas de bipes sobrepostos)
    if (changed) playNotifSound();
  }

  let refreshingPrices = false;

  async function refreshRSIPrices() {
    if (refreshingPrices || !dataLoaded) return;
    refreshingPrices = true;
    try {
      const previous = pricesData; // snapshot para comparar antes → agora
      const fresh = await fetchPricesRSI(true); // ignora cache, grava cache novo
      if (fresh) {
        // preserva entradas que só existem na base antiga (ex.: naves fora de venda via UEX)
        const merged = { ...fresh };
        for (const [name, p] of Object.entries(previous || {})) {
          if (!merged[name]) merged[name] = p;
        }
        pricesData = merged;
        lastPricesRefresh = Date.now();
        updateLastRefreshLabel();
        console.log('🔄 RWX: preços RSI atualizados —', new Date().toUTCString());

        // notifica alterações detectadas (compara apenas o que veio da RSI)
        notifyPriceChanges(previous, fresh);

        // re-renderiza a tabela se o viewer estiver aberto — mas NÃO enquanto houver uma nave
        // expandida (senão a expansão se recolhe sozinha na atualização automática de preços);
        // nesse caso, adia e re-renderiza ao fechar a última expansão.
        if (overlay.style.display === 'block' && activeApplyFilters) {
          if (document.querySelector('.details-row')) rwxPendingPriceRerender = true;
          else activeApplyFilters();
        }
      }
    } catch (e) {
      console.warn('⚠️ RWX: falha na atualização periódica de preços:', e.message);
    } finally {
      refreshingPrices = false;
    }
  }

  // tique de 30s: dispara a atualização quando o intervalo vigente vencer
  if (window.location.hostname.includes('robertsspaceindustries.com')) {
    setInterval(() => {
      if (!dataLoaded) return;
      if (Date.now() - lastPricesRefresh >= getRefreshInterval()) refreshRSIPrices();
    }, 30 * 1000);
  }

  /* ================= NOTIFICAÇÕES PENDENTES (restauração) ================= */

  // Reexibe notificações não dispensadas ao carregar a página
  if (window.location.hostname.includes('robertsspaceindustries.com')) {
    loadNotifStore();
    if (notifItems.length) {
      renderNotifications();
      playNotifSound(); // via autoplay policy, pode aguardar a 1ª interação
    }
  }

  /* ===== Alertas de janelas de CCU (segundo plano) ===== */
  // Verifica ao carregar (após o preload) e periodicamente se alguma janela está chegando.
  if (window.location.hostname.includes('robertsspaceindustries.com')) {
    const _rwxRunCcuAlerts = () => { try { rwxCheckCcuAlerts(); } catch (e) { /* silencioso */ } };
    setTimeout(_rwxRunCcuAlerts, 8000);
    setInterval(_rwxRunCcuAlerts, 6 * 60 * 60 * 1000);

    // carrega a consulta rápida de preços (prices.json) e re-renderiza a tabela quando chegar
    _rwxPricesLoad().then(() => {
      if (typeof overlay !== 'undefined' && overlay && overlay.style.display === 'block' && typeof activeApplyFilters === 'function') activeApplyFilters();
      if (notifItems.length) renderNotifications(); // preenche as tabelas de CCU das notificações
    }).catch(() => { });
  }

  /* ================= PRÉ-CARREGAMENTO ================= */

  // Pré-carrega os dados assim que a página do RSI abre, para o viewer abrir instantâneo
  if (window.location.hostname.includes('robertsspaceindustries.com')) {
    const startPreload = () => {
      ensureDataLoaded().then(() => {
        console.log('🚀 RWX: dados pré-carregados, viewer pronto para abertura instantânea');
      }).catch(e => {
        console.warn('⚠️ RWX: falha no pré-carregamento (tentará novamente ao abrir o viewer):', e.message);
      });
    };
    // aguarda o navegador ficar ocioso para não competir com o carregamento da página do RSI
    if ('requestIdleCallback' in window) {
      requestIdleCallback(startPreload, { timeout: 5000 });
    } else {
      setTimeout(startPreload, 3000);
    }
  }

  console.log('RWX Ship Viewer v2.1 loaded successfully!');
  console.log('Available commands:');
  console.log('  - window.RWXShipViewer.open() - Open viewer');
  console.log('  - window.RWXShipViewer.close() - Close viewer');
  console.log('  - window.RWXShipViewer.clearUEXCache() - Clear UEX cache');
  console.log('  - window.RWXShipViewer.getUEXData("100i") - Get UEX data from a ship');

  // Auto-abrir o viewer se veio de outra página (via URL parameter)
  try {
    const urlParams = new URLSearchParams(window.location.search);
    const shouldAutoOpen = urlParams.get('rwx_open_viewer');
    
    if (shouldAutoOpen === 'true') {
      console.log('Auto-opening viewer from URL parameter');
      
      // Tentar abrir múltiplas vezes até conseguir
      let attempts = 0;
      const maxAttempts = 10;
      
      const tryOpen = () => {
        if (window.RWXShipViewer && typeof window.RWXShipViewer.open === 'function') {
          window.RWXShipViewer.open();
          
          // Limpar o parâmetro da URL sem recarregar a página
          const cleanUrl = window.location.origin + window.location.pathname;
          window.history.replaceState({}, document.title, cleanUrl);
          
          console.log('Viewer opened successfully from URL parameter');
        } else if (attempts < maxAttempts) {
          attempts++;
          setTimeout(tryOpen, 500);
        } else {
          console.warn('Could not open viewer after', maxAttempts, 'attempts');
        }
      };
      
      setTimeout(tryOpen, 1000);
    }

    // Auto-abrir a janela oficial de Upgrades se veio de outra página
    const shouldOpenUpgrades = urlParams.get('rwx_open_upgrades');
    if (shouldOpenUpgrades === 'true') {
      console.log('Auto-opening RSI Upgrades from URL parameter');
      // naves p/ filtrar (opcional): do parâmetro de URL ou do sessionStorage (backup)
      let upgradeShip = urlParams.get('rwx_upgrade_ship'); // "To" (direita)
      let upgradeFrom = urlParams.get('rwx_upgrade_from'); // "From" (esquerda, CCU)
      try { if (!upgradeShip) upgradeShip = sessionStorage.getItem('rwx_upgrade_ship'); if (!upgradeFrom) upgradeFrom = sessionStorage.getItem('rwx_upgrade_from'); } catch (e) { }
      // limpa os parâmetros sem recarregar
      const cleanUrl = window.location.origin + window.location.pathname;
      window.history.replaceState({}, document.title, cleanUrl);
      // aguarda o menu da loja renderizar antes de simular o clique
      setTimeout(() => {
        try {
          openRSIUpgrades();
          if (upgradeFrom) { rwxEnsureAllShipsFrom(); rwxFillUpgradeFrom(upgradeFrom); }
          if (upgradeShip) rwxFillUpgradeTo(upgradeShip);
        } catch (e) { console.warn(e); }
      }, 1500);
    }
  } catch (e) {
    console.warn('Could not check URL parameter:', e);
  }

})();