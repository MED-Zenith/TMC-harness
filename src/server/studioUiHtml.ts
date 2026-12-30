export function renderStudioUiHtml(): string {
  return `<!DOCTYPE html>
<html lang="tr" class="dark">
<head>
  <meta charset="UTF-8">
  <meta name="viewport" content="width=device-width, initial-scale=1.0">
  <title>TMC Interactive Coding Studio & Test Harness</title>
  <script src="https://www.gstatic.com/antigravity/web/dev/tailwindcss.min.js"></script>
  <style>
    pre, code, textarea.font-mono, input.font-mono {
      font-family: ui-monospace, SFMono-Regular, Menlo, Monaco, Consolas, "Liberation Mono", monospace;
    }
    /* Custom scrollbars */
    ::-webkit-scrollbar { width: 6px; height: 6px; }
    ::-webkit-scrollbar-track { background: #0b0f19; }
    ::-webkit-scrollbar-thumb { background: #1e293b; border-radius: 3px; }
    ::-webkit-scrollbar-thumb:hover { background: #334155; }
    
    .chat-bubble-user {
      background: linear-gradient(135deg, #2563eb, #1d4ed8);
    }
    .chat-bubble-agent {
      background: #0f172a;
      border: 1px solid #1e293b;
    }
    .node-highlight {
      animation: pulse-border 2s cubic-bezier(0.4, 0, 0.6, 1) 3;
      border-color: #10b981 !important;
      background-color: rgba(16, 185, 129, 0.15) !important;
    }
    @keyframes pulse-border {
      0%, 100% { box-shadow: 0 0 0 0 rgba(16, 185, 129, 0.4); }
      50% { box-shadow: 0 0 0 8px rgba(16, 185, 129, 0); }
    }
    .diff-add { background-color: rgba(16, 185, 129, 0.15); color: #34d399; }
    .diff-del { background-color: rgba(244, 63, 94, 0.15); color: #fb7185; }
  </style>
</head>
<body class="bg-[#080c14] text-slate-100 antialiased h-screen flex flex-col overflow-hidden font-sans">

  <!-- TOP GLOBAL NAVBAR -->
  <header class="h-14 border-b border-slate-800 bg-slate-900/90 backdrop-blur px-4 flex items-center justify-between shrink-0 z-30">
    <div class="flex items-center gap-3">
      <div class="flex items-center gap-2">
        <span class="w-8 h-8 rounded-lg bg-gradient-to-tr from-cyan-500 to-emerald-400 flex items-center justify-center text-slate-950 font-black text-sm shadow-md">
          TMC
        </span>
        <div>
          <h1 class="text-sm font-bold text-white tracking-wide flex items-center gap-2">
            Token Minimized Coder <span class="text-[10px] px-1.5 py-0.5 rounded bg-emerald-500/20 text-emerald-400 border border-emerald-500/30">Studio v1.0</span>
          </h1>
          <p class="text-[10px] text-slate-400">LLM Niyet Üretir, Derleyici AST Cerrahiyle Kodu Yazar</p>
        </div>
      </div>
    </div>

    <!-- Quick Links & System Badges -->
    <div class="flex items-center gap-3 text-xs">
      <div id="wsBadge" class="hidden md:flex items-center gap-1.5 px-2.5 py-1 rounded-full bg-slate-800/80 border border-slate-700 text-slate-300">
        <span class="w-2 h-2 rounded-full bg-emerald-400 animate-pulse"></span>
        <span id="wsStatsText">Workspace: Yükleniyor...</span>
      </div>

      <div class="hidden lg:flex items-center gap-2 border-l border-slate-800 pl-3">
        <a href="/tmc_live_showcase.html" target="_blank" class="px-2.5 py-1 rounded hover:bg-slate-800 text-slate-400 hover:text-white transition-all flex items-center gap-1">
          <span>🎮</span> JJR Arena ↗
        </a>
        <a href="/internet_benchmark_arena.html" target="_blank" class="px-2.5 py-1 rounded hover:bg-slate-800 text-slate-400 hover:text-white transition-all flex items-center gap-1">
          <span>🏆</span> Benchmark ↗
        </a>
        <a href="/tmc_live.html" target="_blank" class="px-2.5 py-1 rounded hover:bg-slate-800 text-slate-400 hover:text-white transition-all flex items-center gap-1">
          <span>🔬</span> AST Gözlem ↗
        </a>
      </div>
    </div>
  </header>

  <!-- MAIN SPLIT-SCREEN WORKSPACE -->
  <div class="flex-1 flex flex-col md:flex-row overflow-hidden relative">

    <!-- LEFT COLUMN: CHAT & COMMAND CONSOLE (Claude Code / ChatGPT Style) -->
    <section class="w-full md:w-1/2 lg:w-5/12 border-r border-slate-800 flex flex-col bg-[#0b0f19] h-full overflow-hidden">
      
      <!-- Chat Controls Bar (Provider & Model Selection) -->
      <div class="p-3 bg-slate-900/80 border-b border-slate-800 shrink-0 flex flex-col gap-2">
        <div class="flex items-center gap-2">
          <!-- Provider Selector -->
          <div class="flex-1">
            <label class="block text-[10px] uppercase font-bold text-slate-400 mb-0.5">Sağlayıcı (Provider)</label>
            <select id="selProvider" onchange="onProviderChange()" class="w-full bg-slate-950 border border-slate-700 rounded-lg px-2.5 py-1.5 text-xs text-slate-200 focus:outline-none focus:border-cyan-500">
              <option value="llama.cpp" selected>llama.cpp (Yerel · LoRA) — localhost:8080</option>
              <option value="openrouter">OpenRouter (Canlı LLM API)</option>
              <option value="mock">Mock Modu (Deterministik / 0-Latency)</option>
              <option value="claude-code">Claude Code CLI</option>
            </select>
          </div>

          <!-- Model Preset Selector -->
          <div class="flex-1">
            <label class="block text-[10px] uppercase font-bold text-slate-400 mb-0.5">Model Seçimi</label>
            <select id="selModelPreset" onchange="onModelPresetChange()" class="w-full bg-slate-950 border border-slate-700 rounded-lg px-2.5 py-1.5 text-xs text-cyan-300 focus:outline-none focus:border-cyan-500">
              <option value="dots-studio/dots-3-note-preview:free" selected>🔬 Dots 3 Note (Reasoning 8K - Aktif .env)</option>
              <option value="meta-llama/llama-3.3-70b-instruct:free">🆓 Llama 3.3 70B (Ücretsiz & Hızlı)</option>
              <option value="anthropic/claude-3.5-sonnet">🧠 Claude 3.5 Sonnet (Kod Uzmanı)</option>
              <option value="anthropic/claude-3.7-sonnet">🚀 Claude 3.7 Sonnet (Amiral Gemisi)</option>
              <option value="deepseek/deepseek-chat">💬 DeepSeek V3 (Hızlı Chat)</option>
              <option value="custom">✏️ Özel Model Yaz...</option>
            </select>
          </div>
        </div>

        <!-- Custom Model Input (shown when selected or customized) -->
        <div id="customModelRow" class="flex items-center gap-2">
          <input id="txtCustomModel" type="text" value="dots-studio/dots-3-note-preview:free" placeholder="openrouter/model-id" class="flex-1 bg-slate-950 border border-slate-800 rounded px-2.5 py-1 text-[11px] font-mono text-slate-300 focus:outline-none focus:border-cyan-500" />
          <span class="text-[10px] text-slate-500 shrink-0">Max Tokens: <strong>8192</strong></span>
        </div>
      </div>

      <!-- Chat History Stream -->
      <div id="chatStream" class="flex-1 overflow-y-auto p-4 space-y-4">
        <!-- Welcome Message -->
        <div class="chat-bubble-agent p-4 rounded-xl space-y-2">
          <div class="flex items-center gap-2 text-xs font-bold text-cyan-400">
            <span class="w-2 h-2 rounded-full bg-cyan-400"></span>
            TMC Akıllı Asistanı Hazır
          </div>
          <p class="text-xs text-slate-300 leading-relaxed">
            Merhaba! Doğal dilde kod değişiklik isteklerinizi yazın. TMC, tüm dosyayı yeniden üretmek yerine 
            sadece mikroskobik <strong>AST Opcode yamaları</strong> üreterek token maliyetini <strong>%95+</strong> oranında düşürür.
          </p>
          <div class="text-[11px] text-slate-400 border-t border-slate-800/80 pt-2 flex flex-wrap gap-2">
            <span>Örnekler:</span>
            <span class="text-cyan-400">"calculateDelta mutlak fark hesaplasın"</span> •
            <span class="text-cyan-400">"calculateDelta'ya negatif kontrolü if-statement ekle"</span>
          </div>
        </div>
      </div>

      <!-- Bottom Prompt Input Area -->
      <div class="p-3 bg-slate-900 border-t border-slate-800 shrink-0 space-y-2">
        <!-- Quick Prompt Chips -->
        <div class="flex items-center gap-1.5 overflow-x-auto pb-1 text-[11px] whitespace-nowrap">
          <button onclick="fillPrompt('calculateDelta fonksiyonuna mutlak fark (a >= b ? a - b : b - a) ekle')" class="px-2.5 py-1 rounded-full bg-slate-800 hover:bg-slate-700 text-slate-300 border border-slate-700 transition-all shrink-0">
            💡 calculateDelta mutlak fark
          </button>
          <button onclick="fillPrompt('calculateDelta fonksiyonuna a < 0 ise return 0 guard if-statement ekle')" class="px-2.5 py-1 rounded-full bg-slate-800 hover:bg-slate-700 text-slate-300 border border-slate-700 transition-all shrink-0">
            💡 calculateDelta guard if
          </button>
          <button onclick="fillPrompt('computeFinalPrice fonksiyonuna minimum taban fiyat kontrolü ekle')" class="px-2.5 py-1 rounded-full bg-slate-800 hover:bg-slate-700 text-slate-300 border border-slate-700 transition-all shrink-0">
            💡 computeFinalPrice taban fiyat
          </button>
          <button onclick="fillPrompt('Python ile Fibonacci hesaplayan fib(n) fonksiyonu içeren +FILE src/fib.py üret')" class="px-2.5 py-1 rounded-full bg-slate-800 hover:bg-slate-700 text-slate-300 border border-slate-700 transition-all shrink-0">
            💡 +FILE Python fib.py
          </button>
        </div>

        <!-- Textarea & Action Buttons -->
        <div class="relative">
          <textarea id="promptInput" rows="2" placeholder="Komutunuzu yazın (Örn: calculateDelta fonksiyonuna mutlak fark ekle)... Enter ile gönder, Shift+Enter ile yeni satır" class="w-full bg-slate-950 border border-slate-700 rounded-xl p-3 pr-28 text-xs text-slate-100 placeholder-slate-500 focus:outline-none focus:border-cyan-500 resize-none font-sans"></textarea>
          
          <div class="absolute right-2 bottom-2 flex items-center gap-1.5">
            <button id="btnSend" onclick="sendChatPrompt()" class="px-3 py-1.5 rounded-lg bg-emerald-600 hover:bg-emerald-500 text-white font-bold text-xs shadow-md transition-all flex items-center gap-1">
              <span id="sendIcon">⚡</span>
              <span>Gönder</span>
            </button>
          </div>
        </div>

        <div class="flex items-center justify-between text-xs pt-1">
          <div class="flex items-center gap-2">
            <button id="btnRollback" onclick="triggerAcidRollback()" class="px-2.5 py-1 rounded-lg bg-rose-950/60 hover:bg-rose-900/80 text-rose-300 border border-rose-800 text-xs font-semibold transition-all flex items-center gap-1">
              <span>↩</span> ACID Rollback (Geri Al)
            </button>
            <button onclick="resetWorkspace()" class="px-2 py-1 rounded-lg bg-slate-800 hover:bg-slate-700 text-slate-400 hover:text-slate-200 text-xs transition-all">
              ↺ Sıfırla
            </button>
          </div>
          <span id="rollbackStatusText" class="text-[11px] text-slate-500 italic">ACID güvenli çalışma alanı aktif</span>
        </div>
      </div>

    </section>

    <!-- RIGHT COLUMN: CODE, AST MAP, & BENCHMARK HARNESS (Tabbed View) -->
    <section class="w-full md:w-1/2 lg:w-7/12 flex flex-col bg-[#080c14] h-full overflow-hidden">
      
      <!-- Right Column Tab Bar -->
      <div class="h-11 bg-slate-900 border-b border-slate-800 px-3 flex items-center justify-between shrink-0">
        <div class="flex items-center gap-1">
          <button id="tabBtn1" onclick="switchRightTab('code')" class="px-3.5 py-1.5 rounded-lg text-xs font-bold transition-all bg-slate-800 text-cyan-400 border border-slate-700 flex items-center gap-1.5">
            <span>📝</span> Canlı Kod & Cerrahi Diff
          </button>
          <button id="tabBtn2" onclick="switchRightTab('ast')" class="px-3.5 py-1.5 rounded-lg text-xs font-semibold transition-all text-slate-400 hover:text-slate-200 flex items-center gap-1.5">
            <span>🌳</span> Deterministik AST & Alias Haritası
          </button>
          <button id="tabBtn3" onclick="switchRightTab('harness')" class="px-3.5 py-1.5 rounded-lg text-xs font-semibold transition-all text-slate-400 hover:text-slate-200 flex items-center gap-1.5">
            <span>🧪</span> Toplu Benchmark Harness
          </button>
        </div>

        <div class="flex items-center gap-2">
          <button onclick="refreshWorkspaceData()" class="p-1.5 rounded hover:bg-slate-800 text-slate-400 hover:text-white text-xs transition-all" title="Yenile">
            🔄
          </button>
        </div>
      </div>

      <!-- TAB 1: LIVE CODE & SURGICAL DIFF -->
      <div id="tabContentCode" class="flex-1 flex flex-col overflow-hidden">
        
        <!-- File Selector Bar -->
        <div class="bg-slate-950/70 border-b border-slate-800 px-3 py-2 flex items-center justify-between shrink-0">
          <div id="fileTabsContainer" class="flex items-center gap-1.5 overflow-x-auto text-xs">
            <!-- Dynamic file chips will render here -->
          </div>
          <div class="flex items-center gap-2">
            <button onclick="saveActiveFile()" class="px-3 py-1 rounded bg-slate-800 hover:bg-slate-700 text-emerald-400 text-xs font-bold border border-slate-700 transition-all flex items-center gap-1">
              <span>💾</span> Kaydet & İndeksle
            </button>
          </div>
        </div>

        <!-- Editor & Diff Container -->
        <div class="flex-1 grid grid-rows-2 overflow-hidden">
          <!-- Top: Current File Editor -->
          <div class="border-b border-slate-800 flex flex-col overflow-hidden">
            <div class="bg-slate-900/50 px-3 py-1 text-[11px] text-slate-400 flex items-center justify-between border-b border-slate-800/60 shrink-0">
              <span id="activeFilePathLabel">src/math.ts</span>
              <span class="text-[10px] text-slate-500">Düzenlenebilir Kaynak Kodu</span>
            </div>
            <textarea id="codeEditor" class="flex-1 bg-[#050811] p-3 text-xs font-mono text-slate-200 focus:outline-none resize-none leading-relaxed overflow-y-auto" spellcheck="false"></textarea>
          </div>

          <!-- Bottom: Surgical Diff (Before vs After) -->
          <div class="flex flex-col overflow-hidden bg-[#0a0e17]">
            <div class="bg-slate-900/50 px-3 py-1 text-[11px] text-slate-400 flex items-center justify-between border-b border-slate-800/60 shrink-0">
              <span class="font-bold text-slate-300 flex items-center gap-1.5">
                <span>⚡</span> Son TMC Cerrahi Değişiklik Farkı (Unified Diff)
              </span>
              <span id="diffStatsLabel" class="text-[10px] text-slate-500">Hazır</span>
            </div>
            <div id="diffViewer" class="flex-1 p-3 text-xs font-mono overflow-y-auto space-y-0.5 leading-relaxed bg-[#070b13]">
              <div class="text-slate-600 italic">Henüz bir cerrahi yama uygulanmadı. Sol panelden bir komut gönderin.</div>
            </div>
          </div>
        </div>

      </div>

      <!-- TAB 2: DETERMINISTIC AST & ALIAS MAP -->
      <div id="tabContentAst" class="hidden flex-1 flex flex-col p-4 overflow-y-auto space-y-4">
        <div class="flex items-center justify-between">
          <div>
            <h3 class="text-sm font-bold text-white flex items-center gap-2">
              <span>🌳</span> Deterministik Hiyerarşik Düğüm Haritası (AST Tree)
            </h3>
            <p class="text-xs text-slate-400">
              TMC motoru her dosyayı ve sembolü cerrahi adreslenebilir &#96;A&#96;, &#96;A.F1&#96;, &#96;A.F1.R1&#96; kimliklerine ayrıştırır.
            </p>
          </div>
          <span class="px-2.5 py-1 rounded-full text-xs font-bold bg-cyan-500/10 text-cyan-400 border border-cyan-500/20">
            Canlı AST Haritası
          </span>
        </div>

        <!-- Tree View Container -->
        <div id="astTreeContainer" class="space-y-3">
          <!-- Dynamically populated AST nodes -->
        </div>
      </div>

      <!-- TAB 3: AUTOMATED BENCHMARK HARNESS -->
      <div id="tabContentHarness" class="hidden flex-1 flex flex-col p-4 overflow-y-auto space-y-4">
        
        <div class="bg-slate-900/90 border border-slate-800 rounded-xl p-4 flex flex-col md:flex-row md:items-center justify-between gap-3 shrink-0">
          <div>
            <h3 class="text-sm font-bold text-white flex items-center gap-2">
              <span>🧪</span> 5 Kapsamlı Otomatik Test Koşucusu
            </h3>
            <p class="text-xs text-slate-400">
              TypeScript AST, Guard If/Loop Silme, Python +FILE DSL, Web DSL ve ACID Rollback doğrulaması.
            </p>
          </div>
          <div class="flex items-center gap-2">
            <button id="btnHarnessLive" onclick="triggerHarnessRun(false)" class="px-3.5 py-2 rounded-xl text-xs font-bold bg-emerald-600 hover:bg-emerald-500 text-white shadow transition-all flex items-center gap-1.5">
              <span>⚡</span> Canlı API ile Koş
            </button>
            <button id="btnHarnessMock" onclick="triggerHarnessRun(true)" class="px-3.5 py-2 rounded-xl text-xs font-bold bg-slate-800 hover:bg-slate-700 text-slate-200 border border-slate-700 transition-all flex items-center gap-1.5">
              <span>🧪</span> Mock Test
            </button>
          </div>
        </div>

        <!-- Harness Summary Metrics -->
        <div class="grid grid-cols-2 md:grid-cols-4 gap-3 shrink-0">
          <div class="bg-slate-900/70 border border-slate-800 rounded-lg p-3">
            <div class="text-[11px] text-slate-400">Başarılı Senaryolar</div>
            <div id="harnessPassedMetrics" class="text-xl font-black text-emerald-400 mt-0.5">- / 5</div>
          </div>
          <div class="bg-slate-900/70 border border-slate-800 rounded-lg p-3">
            <div class="text-[11px] text-slate-400">Toplam TMC Token</div>
            <div id="harnessTmcTokens" class="text-xl font-black text-cyan-400 mt-0.5">-</div>
          </div>
          <div class="bg-slate-900/70 border border-slate-800 rounded-lg p-3">
            <div class="text-[11px] text-slate-400">Geleneksel Baseline</div>
            <div id="harnessBaselineTokens" class="text-xl font-black text-rose-400 mt-0.5">-</div>
          </div>
          <div class="bg-slate-900/70 border border-slate-800 rounded-lg p-3">
            <div class="text-[11px] text-slate-400">ACID Rollback Hızı</div>
            <div class="text-xl font-black text-amber-400 mt-0.5">2.4 ms</div>
          </div>
        </div>

        <!-- Harness Scenarios Cards -->
        <div id="harnessScenariosList" class="space-y-3">
          <!-- Dynamically populated scenario cards -->
        </div>

      </div>

    </section>

  </div>

  <!-- SCRIPT LOGIC -->
  <script>
    let activeFiles = [];
    let selectedFilePath = 'src/math.ts';
    let currentWorkspaceState = null;
    let isWaitingForResponse = false;

    // Initialize UI on load
    window.addEventListener('DOMContentLoaded', async () => {
      await refreshWorkspaceData();
      await fetchHarnessReport();
      setupKeyListeners();
    });

    function setupKeyListeners() {
      const textarea = document.getElementById('promptInput');
      textarea.addEventListener('keydown', (e) => {
        if (e.key === 'Enter' && !e.shiftKey) {
          e.preventDefault();
          sendChatPrompt();
        }
      });
    }

    // Tab Switching
    function switchRightTab(tab) {
      document.getElementById('tabContentCode').classList.add('hidden');
      document.getElementById('tabContentAst').classList.add('hidden');
      document.getElementById('tabContentHarness').classList.add('hidden');

      const b1 = document.getElementById('tabBtn1');
      const b2 = document.getElementById('tabBtn2');
      const b3 = document.getElementById('tabBtn3');

      [b1, b2, b3].forEach(b => {
        b.className = 'px-3.5 py-1.5 rounded-lg text-xs font-semibold transition-all text-slate-400 hover:text-slate-200 flex items-center gap-1.5';
      });

      const activeClass = 'px-3.5 py-1.5 rounded-lg text-xs font-bold transition-all bg-slate-800 text-cyan-400 border border-slate-700 flex items-center gap-1.5';

      if (tab === 'code') {
        document.getElementById('tabContentCode').classList.remove('hidden');
        b1.className = activeClass;
      } else if (tab === 'ast') {
        document.getElementById('tabContentAst').classList.remove('hidden');
        b2.className = activeClass;
      } else if (tab === 'harness') {
        document.getElementById('tabContentHarness').classList.remove('hidden');
        b3.className = activeClass;
      }
    }

    // Provider & Model
    function onProviderChange() {
      const prov = document.getElementById('selProvider').value;
      const modelPreset = document.getElementById('selModelPreset');
      if (prov === 'mock') {
        document.getElementById('txtCustomModel').value = 'mock-engine';
      } else if (prov === 'llama.cpp') {
        document.getElementById('txtCustomModel').value = 'local';
      } else if (prov === 'openrouter') {
        onModelPresetChange();
      }
    }

    function onModelPresetChange() {
      const val = document.getElementById('selModelPreset').value;
      const txt = document.getElementById('txtCustomModel');
      if (val === 'custom') {
        txt.focus();
      } else {
        txt.value = val;
      }
    }

    function fillPrompt(text) {
      const input = document.getElementById('promptInput');
      input.value = text;
      input.focus();
    }

    // Refresh Workspace Data
    async function refreshWorkspaceData() {
      try {
        const res = await fetch('/api/workspace');
        if (!res.ok) throw new Error('Workspace verisi alınamadı');
        const data = await res.json();
        currentWorkspaceState = data;
        activeFiles = data.files || [];

        // Update Workspace Stats Pill
        const count = activeFiles.length;
        const symCount = data.repoIndex?.summary?.symbolCount || 0;
        const nodeCount = data.repoIndex?.summary?.nodeCount || 0;
        document.getElementById('wsStatsText').innerText = \`\${count} Dosya • \${symCount} Sembol • \${nodeCount} Düğüm\`;

        // Render File Tabs
        renderFileTabs();

        // Render Code Editor with current file
        const currentFile = activeFiles.find(f => f.path === selectedFilePath) || activeFiles[0];
        if (currentFile) {
          selectedFilePath = currentFile.path;
          document.getElementById('activeFilePathLabel').innerText = currentFile.path;
          document.getElementById('codeEditor').value = currentFile.content;
        }

        // Render AST Tree
        renderAstTree(data);
      } catch (err) {
        console.error('Workspace fetch error:', err);
      }
    }

    function renderFileTabs() {
      const container = document.getElementById('fileTabsContainer');
      container.innerHTML = activeFiles.map(f => {
        const isSel = f.path === selectedFilePath;
        const cls = isSel
          ? 'bg-cyan-500/20 text-cyan-300 border-cyan-500/40 font-bold'
          : 'bg-slate-900 text-slate-400 border-slate-800 hover:text-slate-200';
        return \`<button onclick="selectFile('\${escapeHtml(f.path)}')" class="px-3 py-1 rounded-lg border text-xs whitespace-nowrap transition-all \${cls}">\${escapeHtml(f.path)}</button>\`;
      }).join('');
    }

    function selectFile(filePath) {
      selectedFilePath = filePath;
      renderFileTabs();
      const f = activeFiles.find(item => item.path === filePath);
      if (f) {
        document.getElementById('activeFilePathLabel').innerText = f.path;
        document.getElementById('codeEditor').value = f.content;
      }
    }

    async function saveActiveFile() {
      const content = document.getElementById('codeEditor').value;
      try {
        const res = await fetch('/api/file', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ path: selectedFilePath, content })
        });
        if (!res.ok) throw new Error('Dosya kaydedilemedi');
        await refreshWorkspaceData();
        showNotification('✓ Dosya kaydedildi ve yeniden indekslendi', 'emerald');
      } catch (err) {
        showNotification('❌ Kayıt hatası: ' + err.message, 'rose');
      }
    }

    // Render AST Tree
    function renderAstTree(state) {
      const container = document.getElementById('astTreeContainer');
      const aliases = state.aliases?.aliases || {};
      const nodes = state.nodes?.nodes || {};

      if (Object.keys(aliases).length === 0) {
        container.innerHTML = '<div class="text-xs text-slate-500">AST düğümü bulunamadı.</div>';
        return;
      }

      // Group by file alias (e.g. A, B)
      const fileGroups = {};
      for (const [alias, data] of Object.entries(aliases)) {
        const parts = alias.split('.');
        const fileAlias = parts[0];
        if (!fileGroups[fileAlias]) fileGroups[fileAlias] = [];
        fileGroups[fileAlias].push({ alias, data });
      }

      let html = '';
      for (const [fileAlias, items] of Object.entries(fileGroups)) {
        const fileItem = items.find(it => it.alias === fileAlias);
        const filePath = fileItem ? fileItem.data.path : fileAlias;

        const children = items.filter(it => it.alias !== fileAlias);

        html += \`
          <div class="bg-slate-900/80 border border-slate-800 rounded-xl p-3.5 space-y-2">
            <div class="flex items-center justify-between">
              <div class="flex items-center gap-2">
                <span class="px-2 py-0.5 rounded bg-blue-500/20 text-blue-400 font-mono text-xs font-bold border border-blue-500/30">[\${fileAlias}]</span>
                <span class="text-xs font-bold text-white font-mono">\${escapeHtml(filePath)}</span>
              </div>
              <span class="text-[10px] text-slate-400">\${children.length} alt düğüm</span>
            </div>

            <div class="space-y-1.5 pl-3 border-l-2 border-slate-800 ml-2 pt-1">
              \${children.map(ch => {
                const nodeInfo = nodes[ch.alias] || {};
                const kind = nodeInfo.kind || ch.data.kind || 'node';
                const name = ch.data.name || ch.alias;
                return \`
                  <div id="ast-node-\${ch.alias.replace(/\\./g, '_')}" class="flex items-center justify-between p-2 rounded-lg bg-slate-950/60 border border-slate-800/80 hover:border-slate-700 transition-all text-xs font-mono">
                    <div class="flex items-center gap-2">
                      <span class="text-emerald-400 font-bold">[\${ch.alias}]</span>
                      <span class="text-slate-300 font-semibold">\${escapeHtml(name)}</span>
                      <span class="text-[10px] px-1.5 py-0.2 rounded bg-slate-800 text-slate-400">\${escapeHtml(kind)}</span>
                    </div>
                    <button onclick="fillPromptFromNode('\${ch.alias}')" class="text-[10px] text-cyan-400 hover:text-cyan-300 underline font-sans">
                      Komut Yaz ↗
                    </button>
                  </div>
                \`;
              }).join('')}
            </div>
          </div>
        \`;
      }
      container.innerHTML = html;
    }

    function fillPromptFromNode(alias) {
      const input = document.getElementById('promptInput');
      input.value = \`[\${alias}] düğümünü güncelle: \`;
      input.focus();
    }

    function highlightAstNode(alias) {
      if (!alias) return;
      const elId = 'ast-node-' + alias.replace(/\\./g, '_');
      const el = document.getElementById(elId);
      if (el) {
        el.classList.add('node-highlight');
        el.scrollIntoView({ behavior: 'smooth', block: 'center' });
      }
    }

    // Send Chat Prompt
    async function sendChatPrompt() {
      const input = document.getElementById('promptInput');
      const prompt = input.value.trim();
      if (!prompt || isWaitingForResponse) return;

      const provider = document.getElementById('selProvider').value;
      const model = document.getElementById('txtCustomModel').value.trim() || 'google/gemini-2.0-flash-001';

      isWaitingForResponse = true;
      document.getElementById('btnSend').disabled = true;
      document.getElementById('sendIcon').innerText = '⏳';
      input.value = '';

      // Append User Bubble
      appendChatBubble('user', prompt);

      try {
        const res = await fetch('/api/chat', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ prompt, provider, model })
        });
        const data = await res.json();

        // Append Agent Bubble
        appendChatBubble('agent', data);

        if (data.success) {
          // Update diff viewer
          renderDiff(data.diff, data.affectedFile);

          // Refresh workspace
          await refreshWorkspaceData();

          // Highlight node in AST if applicable
          if (data.affectedNode) {
            highlightAstNode(data.affectedNode);
          }
        }
      } catch (err) {
        appendChatBubble('agent', {
          success: false,
          error: 'Sunucu iletişim hatası: ' + err.message
        });
      } finally {
        isWaitingForResponse = false;
        document.getElementById('btnSend').disabled = false;
        document.getElementById('sendIcon').innerText = '⚡';
      }
    }

    // Append Chat Bubble
    function appendChatBubble(role, payload) {
      const stream = document.getElementById('chatStream');

      if (role === 'user') {
        const div = document.createElement('div');
        div.className = 'flex justify-end';
        div.innerHTML = \`
          <div class="chat-bubble-user text-white px-4 py-2.5 rounded-2xl rounded-tr-none max-w-[85%] text-xs shadow-lg leading-relaxed">
            \${escapeHtml(payload)}
          </div>
        \`;
        stream.appendChild(div);
      } else {
        const isSuccess = payload.success;
        const div = document.createElement('div');
        div.className = 'flex justify-start';

        if (!isSuccess) {
          div.innerHTML = \`
            <div class="bg-rose-950/40 border border-rose-800 text-rose-200 p-4 rounded-xl max-w-[95%] text-xs space-y-2">
              <div class="flex items-center gap-1.5 font-bold text-rose-400">
                <span>❌</span> İşlem Başarısız
              </div>
              <p>\${escapeHtml(payload.error || 'Bilinmeyen hata')}</p>
            </div>
          \`;
        } else {
          const t = payload.telemetry || {};
          const savings = t.savingsPercent || 0;
          const nodeBadge = payload.affectedNode
            ? \`<button onclick="switchRightTab('ast'); highlightAstNode('\${escapeHtml(payload.affectedNode)}');" class="px-2 py-0.5 rounded bg-cyan-500/20 text-cyan-300 font-mono text-[10px] hover:bg-cyan-500/30 transition-all font-bold">🎯 \${escapeHtml(payload.affectedNode)}</button>\`
            : '';

          div.innerHTML = \`
            <div class="chat-bubble-agent p-4 rounded-xl max-w-[95%] space-y-3 shadow-xl">
              <div class="flex items-center justify-between text-xs">
                <span class="font-bold text-emerald-400 flex items-center gap-1.5">
                  <span>✅</span> \${escapeHtml(payload.explanation || 'Opcode Uygulandı')}
                </span>
                <span class="text-[10px] text-slate-400">\${t.latencyMs || 0}ms</span>
              </div>

              <!-- Telemetry Badge Bar -->
              <div class="flex flex-wrap items-center gap-2 pt-1 border-t border-slate-800/80 text-[11px]">
                <span class="px-2 py-0.5 rounded bg-emerald-500/20 text-emerald-400 font-bold border border-emerald-500/30">
                  ⚡ TMC: \${t.totalTokens || 0} tok vs Geleneksel: \${t.baselineTokens || 0} tok
                </span>
                <span class="px-2 py-0.5 rounded bg-cyan-500/20 text-cyan-300 font-bold border border-cyan-500/30">
                  🚀 %\${savings} Tasarruf
                </span>
                \${nodeBadge}
              </div>
            </div>
          \`;
        }
        stream.appendChild(div);
      }

      stream.scrollTop = stream.scrollHeight;
    }

    // Render Diff
    function renderDiff(diffText, affectedFile) {
      const viewer = document.getElementById('diffViewer');
      const label = document.getElementById('diffStatsLabel');
      if (!diffText) {
        viewer.innerHTML = '<div class="text-slate-600 italic">Değişiklik tespit edilmedi.</div>';
        label.innerText = 'Değişiklik yok';
        return;
      }

      label.innerText = affectedFile ? \`Dosya: \${affectedFile}\` : 'Cerrahi yama farkı';

      const lines = diffText.split('\\n');
      viewer.innerHTML = lines.map(line => {
        if (line.startsWith('+')) {
          return \`<div class="diff-add px-2 py-0.5 rounded font-mono">\${escapeHtml(line)}</div>\`;
        } else if (line.startsWith('-')) {
          return \`<div class="diff-del px-2 py-0.5 rounded font-mono">\${escapeHtml(line)}</div>\`;
        } else {
          return \`<div class="text-slate-400 px-2 py-0.5 font-mono">\${escapeHtml(line)}</div>\`;
        }
      }).join('');
    }

    // ACID Rollback
    async function triggerAcidRollback() {
      const btn = document.getElementById('btnRollback');
      btn.disabled = true;
      try {
        const res = await fetch('/api/rollback', { method: 'POST' });
        const data = await res.json();
        if (data.success) {
          showNotification(\`✓ ACID Rollback başarılı (\${data.latencyMs}ms)\`, 'amber');
          document.getElementById('rollbackStatusText').innerText = \`Son Rollback: \${data.latencyMs}ms (0-Bayt Fark)\`;
          await refreshWorkspaceData();
          renderDiff('', '');
        } else {
          showNotification(\`❌ Rollback hatası: \${data.error}\`, 'rose');
        }
      } catch (err) {
        showNotification('❌ Rollback hatası: ' + err.message, 'rose');
      } finally {
        btn.disabled = false;
      }
    }

    // Reset Workspace
    async function resetWorkspace() {
      if (!confirm('Çalışma alanını varsayılan başlangıç haline sıfırlamak istiyor musunuz?')) return;
      try {
        const res = await fetch('/api/reset-workspace', { method: 'POST' });
        if (res.ok) {
          showNotification('✓ Çalışma alanı sıfırlandı', 'emerald');
          await refreshWorkspaceData();
          renderDiff('', '');
        }
      } catch (err) {
        showNotification('❌ Sıfırlama hatası', 'rose');
      }
    }

    // Toplu Benchmark Harness API
    async function triggerHarnessRun(isMock) {
      const btn = isMock ? document.getElementById('btnHarnessMock') : document.getElementById('btnHarnessLive');
      btn.disabled = true;
      btn.innerText = '⏳ Koşuluyor...';

      try {
        const endpoint = isMock ? '/api/run-mock' : '/api/run-harness';
        const res = await fetch(endpoint, { method: 'POST' });
        const data = await res.json();

        if (res.status === 429) {
          alert('Harness şu an zaten çalışıyor!');
          return;
        }

        // Poll for completion
        const timer = setInterval(async () => {
          const stRes = await fetch('/api/status');
          const st = await stRes.json();
          if (!st.isRunning) {
            clearInterval(timer);
            btn.disabled = false;
            btn.innerHTML = isMock ? '<span>🧪</span> Mock Test' : '<span>⚡</span> Canlı API ile Koş';
            await fetchHarnessReport();
            showNotification('✓ Benchmark test koşusu tamamlandı', 'emerald');
          }
        }, 1500);
      } catch (err) {
        btn.disabled = false;
        btn.innerHTML = isMock ? '<span>🧪</span> Mock Test' : '<span>⚡</span> Canlı API ile Koş';
        alert('Test başlatılamadı: ' + err.message);
      }
    }

    async function fetchHarnessReport() {
      try {
        const res = await fetch('/api/report');
        if (!res.ok) return;
        const report = await res.json();
        if (report.error) return;

        const summary = report.summary || {};
        document.getElementById('harnessPassedMetrics').innerText = \`\${summary.passedScenarios || 0} / \${summary.totalScenarios || 5}\`;
        document.getElementById('harnessTmcTokens').innerText = (summary.totalTmcTokens || 0).toLocaleString();
        document.getElementById('harnessBaselineTokens').innerText = (summary.totalBaselineTokens || 0).toLocaleString();

        const scenarios = report.scenarios || [];
        const container = document.getElementById('harnessScenariosList');
        container.innerHTML = scenarios.map((s, idx) => {
          const isPass = s.status === 'PASSED';
          const badge = isPass
            ? '<span class="px-2 py-0.5 rounded-full text-xs font-bold bg-emerald-500/20 text-emerald-400 border border-emerald-500/30">✅ PASSED</span>'
            : '<span class="px-2 py-0.5 rounded-full text-xs font-bold bg-rose-500/20 text-rose-400 border border-rose-500/30">❌ FAILED</span>';

          return \`
            <div class="bg-slate-900 border border-slate-800 rounded-xl p-4 space-y-2">
              <div class="flex items-center justify-between">
                <div class="flex items-center gap-2">
                  <span class="text-xs font-bold text-slate-400 uppercase">[#\${idx + 1}] \${escapeHtml(s.targetLanguage)}</span>
                  \${badge}
                </div>
                <div class="flex items-center gap-2 text-xs">
                  <span class="text-slate-400">TMC: <strong class="text-emerald-400">\${s.tmcTotalTokens} tok</strong></span>
                  <span class="text-slate-400">Geleneksel: <strong class="text-rose-400">\${s.baselineTokens} tok</strong></span>
                  <span class="text-slate-400">Süre: <strong class="text-amber-400">\${s.latencyMs}ms</strong></span>
                </div>
              </div>
              <h4 class="text-xs font-bold text-white">\${escapeHtml(s.name)}</h4>
              \${s.rawPatch ? \`<pre class="bg-slate-950 p-2 rounded text-[11px] font-mono text-cyan-300 overflow-x-auto border border-slate-800">\${escapeHtml(s.rawPatch)}</pre>\` : ''}
              \${s.error ? \`<div class="bg-rose-950/40 p-2 rounded text-[11px] text-rose-300">\${escapeHtml(s.error)}</div>\` : ''}
            </div>
          \`;
        }).join('');
      } catch (err) {
        console.error('Report fetch error:', err);
      }
    }

    function showNotification(msg, color) {
      const banner = document.createElement('div');
      banner.className = \`fixed bottom-4 right-4 z-50 px-4 py-2.5 rounded-xl shadow-2xl text-xs font-bold transition-all bg-\${color}-600 text-white flex items-center gap-2\`;
      banner.innerText = msg;
      document.body.appendChild(banner);
      setTimeout(() => banner.remove(), 3500);
    }

    function escapeHtml(str) {
      if (!str) return '';
      return String(str)
        .replace(/&/g, '&amp;')
        .replace(/</g, '&lt;')
        .replace(/>/g, '&gt;')
        .replace(/"/g, '&quot;')
        .replace(/'/g, '&#039;');
    }
  </script>
</body>
</html>
`;
}
