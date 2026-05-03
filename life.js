(function () {
    "use strict";

    var canvas = document.getElementById("grid-canvas");
    var ctx = canvas.getContext("2d");
    var sparkCanvas = document.getElementById("spark-canvas");
    var sparkCtx = sparkCanvas.getContext("2d");

    var N = 64;
    var grid, cellAge, prevGrid;
    var running = false;
    var frameId = null;
    var lastTick = 0;
    var gen = 0;
    var speed = 12;
    var showLines = true;
    var drawMode = "pencil";
    var selectedPattern = null;
    var patternRotation = 0;
    var isDrawing = false;
    var edgeMode = "wrap";
    var cellColor = "#00e676";
    var birthRule = [3];
    var surviveRule = [2, 3];
    var popHistory = [];
    var undoStack = [];
    var maxUndo = 40;
    var prevBirths = 0;
    var prevDeaths = 0;
    var stabilityHash = [];
    var stabilityLabel = "idle";

    var patterns = {
        "GCC-RV":       { tip: "glider, moves diagonal",         cells: [[0,1],[1,2],[2,0],[2,1],[2,2]] },
        "LLVM-BE":      { tip: "lightweight spaceship",          cells: [[0,0],[0,3],[1,4],[2,0],[2,4],[3,1],[3,2],[3,3],[3,4]] },
        "QEMU-SIM":     { tip: "pulsar, period 3 oscillator",    cells: [[2,4],[2,5],[2,6],[2,10],[2,11],[2,12],[4,2],[4,7],[4,9],[4,14],[5,2],[5,7],[5,9],[5,14],[6,2],[6,7],[6,9],[6,14],[7,4],[7,5],[7,6],[7,10],[7,11],[7,12],[9,4],[9,5],[9,6],[9,10],[9,11],[9,12],[10,2],[10,7],[10,9],[10,14],[11,2],[11,7],[11,9],[11,14],[12,2],[12,7],[12,9],[12,14],[14,4],[14,5],[14,6],[14,10],[14,11],[14,12]] },
        "HAL-Lib":      { tip: "block, still life",              cells: [[0,0],[0,1],[1,0],[1,1]] },
        "Spike-ISS":    { tip: "beacon, period 2",               cells: [[0,0],[0,1],[1,0],[2,3],[3,2],[3,3]] },
        "OpenSBI":      { tip: "toad, period 2",                 cells: [[0,1],[0,2],[0,3],[1,0],[1,1],[1,2]] },
        "RVV-Ext":      { tip: "pentadecathlon, period 15",      cells: [[0,5],[1,5],[2,4],[2,6],[3,5],[4,5],[5,5],[6,5],[7,4],[7,6],[8,5],[9,5]] },
        "NumRecipe":    { tip: "r-pentomino, chaotic growth",     cells: [[0,1],[0,2],[1,0],[1,1],[2,1]] },
        "Buildroot":    { tip: "acorn, takes thousands of gens",  cells: [[0,1],[1,3],[2,0],[2,1],[2,4],[2,5],[2,6]] },
        "JTAG-Dbg":     { tip: "diehard, dies at gen 130",       cells: [[0,6],[1,0],[1,1],[2,1],[2,5],[2,6],[2,7]] },
        "SoC-Gen":      { tip: "gosper glider gun",              cells: [[0,24],[1,22],[1,24],[2,12],[2,13],[2,20],[2,21],[2,34],[2,35],[3,11],[3,15],[3,20],[3,21],[3,34],[3,35],[4,0],[4,1],[4,10],[4,16],[4,20],[4,21],[5,0],[5,1],[5,10],[5,14],[5,16],[5,17],[5,22],[5,24],[6,10],[6,16],[6,24],[7,11],[7,15],[8,12],[8,13]] },
        "FPGA-Map":     { tip: "boat, still life",               cells: [[0,0],[0,1],[1,0],[1,2],[2,1]] }
    };

    var themes = [
        { name: "phosphor",  c: "#00e676" },
        { name: "amber",     c: "#ffab00" },
        { name: "ice",       c: "#40c4ff" },
        { name: "copper",    c: "#ff6e40" },
        { name: "lavender",  c: "#b388ff" },
        { name: "rose",      c: "#ff80ab" }
    ];

    function idx(r, c) { return r * N + c; }

    function initGrid(size) {
        N = size;
        grid = new Uint8Array(N * N);
        cellAge = new Uint16Array(N * N);
        prevGrid = new Uint8Array(N * N);
        gen = 0;
        popHistory = [];
        undoStack = [];
        stabilityHash = [];
        stabilityLabel = "idle";
        prevBirths = 0;
        prevDeaths = 0;
        refreshStats();
    }

    function getNeighborCount(r, c) {
        var count = 0;
        for (var dr = -1; dr <= 1; dr++) {
            for (var dc = -1; dc <= 1; dc++) {
                if (dr === 0 && dc === 0) continue;
                var nr = r + dr;
                var nc = c + dc;
                if (edgeMode === "wrap") {
                    nr = (nr + N) % N;
                    nc = (nc + N) % N;
                } else {
                    if (nr < 0 || nr >= N || nc < 0 || nc >= N) continue;
                }
                count += grid[idx(nr, nc)];
            }
        }
        return count;
    }

    function stepGeneration() {
        pushUndo();
        prevGrid.set(grid);
        var next = new Uint8Array(N * N);
        var births = 0;
        var deaths = 0;

        for (var r = 0; r < N; r++) {
            for (var c = 0; c < N; c++) {
                var nb = getNeighborCount(r, c);
                var alive = grid[idx(r, c)];
                var willLive = false;

                if (alive && surviveRule.indexOf(nb) !== -1) willLive = true;
                if (!alive && birthRule.indexOf(nb) !== -1) willLive = true;

                if (willLive) {
                    next[idx(r, c)] = 1;
                    cellAge[idx(r, c)] = alive ? cellAge[idx(r, c)] + 1 : 1;
                    if (!alive) births++;
                } else {
                    next[idx(r, c)] = 0;
                    cellAge[idx(r, c)] = 0;
                    if (alive) deaths++;
                }
            }
        }

        grid = next;
        gen++;
        prevBirths = births;
        prevDeaths = deaths;

        var pop = getPopulation();
        popHistory.push(pop);
        if (popHistory.length > 300) popHistory.shift();

        updateStability();
        refreshStats();

        if (pop === 0 && running) {
            stopSim();
            toast("population extinct at gen " + gen);
        }
    }

    function updateStability() {
        var h = 0;
        for (var i = 0; i < grid.length; i++) {
            if (grid[i]) h = (h * 31 + i) | 0;
        }
        stabilityHash.push(h);
        if (stabilityHash.length > 4) stabilityHash.shift();

        var len = stabilityHash.length;
        if (len >= 2 && stabilityHash[len - 1] === stabilityHash[len - 2]) {
            stabilityLabel = "still life";
        } else if (len >= 3 && stabilityHash[len - 1] === stabilityHash[len - 3]) {
            stabilityLabel = "osc (p2)";
        } else if (len >= 4 && stabilityHash[len - 1] === stabilityHash[len - 4]) {
            stabilityLabel = "osc (p3)";
        } else {
            stabilityLabel = running ? "active" : "paused";
        }
    }

    function floodFill(r, c, visited) {
        if (r < 0 || r >= N || c < 0 || c >= N) return 0;
        var k = idx(r, c);
        if (visited[k] || !grid[k]) return 0;
        visited[k] = 1;
        return 1
            + floodFill(r - 1, c, visited)
            + floodFill(r + 1, c, visited)
            + floodFill(r, c - 1, visited)
            + floodFill(r, c + 1, visited);
    }

    function countClusters() {
        if (N > 96) return "n/a";
        var visited = new Uint8Array(N * N);
        var clusters = 0;
        for (var r = 0; r < N; r++) {
            for (var c = 0; c < N; c++) {
                if (grid[idx(r, c)] && !visited[idx(r, c)]) {
                    floodFill(r, c, visited);
                    clusters++;
                }
            }
        }
        return clusters;
    }

    function getPopulation() {
        var p = 0;
        for (var i = 0; i < grid.length; i++) p += grid[i];
        return p;
    }

    function refreshStats() {
        var pop = getPopulation();
        var density = N > 0 ? ((pop / (N * N)) * 100).toFixed(1) : "0";
        document.getElementById("r-gen").textContent = gen;
        document.getElementById("r-pop").textContent = pop;
        document.getElementById("r-density").textContent = density + "%";
        document.getElementById("r-rate").textContent = "+" + prevBirths + "/-" + prevDeaths;
        document.getElementById("r-status").textContent = stabilityLabel;
        if (gen % 5 === 0 || !running) {
            document.getElementById("r-clusters").textContent = countClusters();
        }
    }

    function cellSize() {
        var wrap = document.getElementById("canvas-wrap");
        var w = wrap.clientWidth - 32; // subtract padding
        var h = wrap.clientHeight - 32;
        return Math.max(2, Math.min(w, h) / N);
    }

    function hexRgb(hex) {
        return [parseInt(hex.slice(1, 3), 16), parseInt(hex.slice(3, 5), 16), parseInt(hex.slice(5, 7), 16)];
    }

    function render() {
        var cs = cellSize();
        var dimCSS = Math.floor(cs * N);

        ctx.fillStyle = "#080808";
        ctx.fillRect(0, 0, dimCSS, dimCSS);

        var rgb = hexRgb(cellColor);

        for (var r = 0; r < N; r++) {
            for (var c = 0; c < N; c++) {
                if (!grid[idx(r, c)] && cellAge[idx(r, c)] === 0) continue;
                var x = c * cs;
                var y = r * cs;

                if (grid[idx(r, c)]) {
                    var age = Math.min(cellAge[idx(r, c)], 60);
                    var bright = 0.45 + (age / 60) * 0.55;
                    ctx.fillStyle = "rgba(" + rgb[0] + "," + rgb[1] + "," + rgb[2] + "," + bright + ")";
                    // Add 0.5 to width/height to prevent sub-pixel gaps between cells
                    ctx.fillRect(x, y, cs + 0.5, cs + 0.5);
                }
            }
        }

        if (showLines && cs > 4) {
            ctx.strokeStyle = "rgba(42,42,42,0.5)";
            ctx.lineWidth = 0.5;
            ctx.beginPath();
            for (var i = 0; i <= N; i++) {
                var p = i * cs;
                ctx.moveTo(p, 0); ctx.lineTo(p, dimCSS);
                ctx.moveTo(0, p); ctx.lineTo(dimCSS, p);
            }
            ctx.stroke();
        }
    }

    function renderSparkline() {
        var w = sparkCanvas.clientWidth;
        var h = 48;
        sparkCanvas.width = w;
        sparkCanvas.height = h;
        sparkCtx.fillStyle = "#0f0f0f";
        sparkCtx.fillRect(0, 0, w, h);

        if (popHistory.length < 2) return;

        var maxPop = 1;
        for (var i = 0; i < popHistory.length; i++) {
            if (popHistory[i] > maxPop) maxPop = popHistory[i];
        }

        var rgb = hexRgb(cellColor);
        sparkCtx.strokeStyle = "rgba(" + rgb[0] + "," + rgb[1] + "," + rgb[2] + ",0.6)";
        sparkCtx.lineWidth = 1.5;
        sparkCtx.beginPath();

        for (var j = 0; j < popHistory.length; j++) {
            var px = (j / (popHistory.length - 1)) * w;
            var py = h - (popHistory[j] / maxPop) * (h - 8) - 4;
            if (j === 0) sparkCtx.moveTo(px, py);
            else sparkCtx.lineTo(px, py);
        }
        sparkCtx.stroke();

        sparkCtx.fillStyle = "rgba(" + rgb[0] + "," + rgb[1] + "," + rgb[2] + ",0.06)";
        sparkCtx.lineTo(w, h);
        sparkCtx.lineTo(0, h);
        sparkCtx.closePath();
        sparkCtx.fill();
    }

    function pushUndo() {
        undoStack.push({ g: new Uint8Array(grid), a: new Uint16Array(cellAge), gen: gen });
        if (undoStack.length > maxUndo) undoStack.shift();
    }

    function popUndo() {
        if (undoStack.length === 0) { toast("nothing to undo"); return; }
        var snap = undoStack.pop();
        grid = snap.g;
        cellAge = snap.a;
        gen = snap.gen;
        refreshStats();
        render();
        renderSparkline();
        toast("undo to gen " + gen);
    }

    function loop(ts) {
        if (!running) return;
        var interval = 1000 / speed;
        if (ts - lastTick >= interval) {
            stepGeneration();
            render();
            renderSparkline();
            lastTick = ts;
        }
        frameId = requestAnimationFrame(loop);
    }

    function startSim() {
        if (running) return;
        running = true;
        stabilityLabel = "active";
        lastTick = performance.now();
        var btn = document.getElementById("btn-run");
        btn.textContent = "pause";
        btn.classList.add("running");
        frameId = requestAnimationFrame(loop);
    }

    function stopSim() {
        running = false;
        if (frameId) cancelAnimationFrame(frameId);
        var btn = document.getElementById("btn-run");
        btn.textContent = "run";
        btn.classList.remove("running");
        stabilityLabel = "paused";
        document.getElementById("r-status").textContent = stabilityLabel;
    }

    function clearAll() {
        stopSim();
        grid.fill(0);
        cellAge.fill(0);
        gen = 0;
        popHistory = [];
        undoStack = [];
        stabilityHash = [];
        stabilityLabel = "idle";
        prevBirths = 0;
        prevDeaths = 0;
        refreshStats();
        render();
        renderSparkline();
    }

    function randomFill() {
        for (var i = 0; i < grid.length; i++) {
            grid[i] = Math.random() < 0.25 ? 1 : 0;
            cellAge[i] = grid[i] ? 1 : 0;
        }
        gen = 0;
        popHistory = [];
        stabilityHash = [];
        refreshStats();
        render();
        renderSparkline();
        toast("random fill, ~25% density");
    }

    function rotatePattern(cells, deg) {
        if (deg === 0) return cells;
        return cells.map(function (p) {
            var r = p[0], c = p[1];
            if (deg === 90)  return [c, -r];
            if (deg === 180) return [-r, -c];
            if (deg === 270) return [-c, r];
            return [r, c];
        });
    }

    function placePattern(row, col, name) {
        var raw = patterns[name].cells;
        var cells = rotatePattern(raw, patternRotation);

        var minR = Infinity, minC = Infinity;
        for (var i = 0; i < cells.length; i++) {
            if (cells[i][0] < minR) minR = cells[i][0];
            if (cells[i][1] < minC) minC = cells[i][1];
        }

        var maxR = -Infinity, maxC = -Infinity;
        for (var j = 0; j < cells.length; j++) {
            var nr = cells[j][0] - minR;
            var nc = cells[j][1] - minC;
            if (nr > maxR) maxR = nr;
            if (nc > maxC) maxC = nc;
        }

        var offR = row - Math.floor(maxR / 2);
        var offC = col - Math.floor(maxC / 2);

        pushUndo();
        for (var k = 0; k < cells.length; k++) {
            var pr = cells[k][0] - minR + offR;
            var pc = cells[k][1] - minC + offC;
            if (edgeMode === "wrap") {
                pr = (pr + N) % N;
                pc = (pc + N) % N;
            } else {
                if (pr < 0 || pr >= N || pc < 0 || pc >= N) continue;
            }
            grid[idx(pr, pc)] = 1;
            cellAge[idx(pr, pc)] = 1;
        }
        refreshStats();
        render();
    }

    function mouseToCell(e) {
        var rect = canvas.getBoundingClientRect();
        var wrap = document.getElementById("canvas-wrap");
        var cs = (rect.width) / N; // Use exact rendered width divided by N
        var col = Math.floor((e.clientX - rect.left) / cs);
        var row = Math.floor((e.clientY - rect.top) / cs);
        if (row < 0 || row >= N || col < 0 || col >= N) return null;
        return { r: row, c: col };
    }

    canvas.addEventListener("mousedown", function (e) {
        var cell = mouseToCell(e);
        if (!cell) return;
        if (selectedPattern) {
            placePattern(cell.r, cell.c, selectedPattern);
            toast("placed " + selectedPattern + " at " + cell.r + "," + cell.c);
            
            // Auto-deselect the pattern so they can draw normally again
            var prev = document.querySelector(".pat-btn.picked");
            if (prev) prev.classList.remove("picked");
            selectedPattern = null;
            return;
        }
        isDrawing = true;
        pushUndo();
        var val = drawMode === "pencil" ? 1 : 0;
        grid[idx(cell.r, cell.c)] = val;
        cellAge[idx(cell.r, cell.c)] = val ? 1 : 0;
        refreshStats();
        render();
    });

    canvas.addEventListener("mousemove", function (e) {
        if (!isDrawing) return;
        var cell = mouseToCell(e);
        if (!cell) return;
        var val = drawMode === "pencil" ? 1 : 0;
        grid[idx(cell.r, cell.c)] = val;
        cellAge[idx(cell.r, cell.c)] = val ? 1 : 0;
        refreshStats();
        render();
    });

    canvas.addEventListener("mouseup", function () { isDrawing = false; });
    canvas.addEventListener("mouseleave", function () { isDrawing = false; });

    canvas.addEventListener("contextmenu", function (e) {
        e.preventDefault();
        drawMode = drawMode === "pencil" ? "eraser" : "pencil";
        document.getElementById("draw-indicator").textContent = drawMode;
        toast("switched to " + drawMode + " (right-click toggles)");
    });

    document.getElementById("btn-run").addEventListener("click", function () {
        running ? stopSim() : startSim();
    });

    document.getElementById("btn-step").addEventListener("click", function () {
        stopSim();
        stepGeneration();
        render();
        renderSparkline();
    });

    document.getElementById("btn-undo").addEventListener("click", popUndo);
    document.getElementById("btn-clear").addEventListener("click", clearAll);
    document.getElementById("btn-random").addEventListener("click", randomFill);

    document.getElementById("speed-slider").addEventListener("input", function (e) {
        speed = parseInt(e.target.value);
        document.getElementById("speed-readout").textContent = speed + "/s";
    });

    document.getElementById("grid-size").addEventListener("change", function (e) {
        var wasRunning = running;
        stopSim();
        initGrid(parseInt(e.target.value));
        fitCanvas();
        if (wasRunning) startSim();
        toast("grid now " + N + "x" + N);
    });

    document.querySelectorAll("[data-edge]").forEach(function (btn) {
        btn.addEventListener("click", function () {
            document.querySelectorAll("[data-edge]").forEach(function (b) { b.classList.remove("active"); });
            btn.classList.add("active");
            edgeMode = btn.dataset.edge;
            toast("edge mode: " + edgeMode);
        });
    });

    document.querySelectorAll(".rot-toggle").forEach(function (btn) {
        btn.addEventListener("click", function () {
            document.querySelectorAll(".rot-toggle").forEach(function (b) { b.classList.remove("active"); });
            btn.classList.add("active");
            patternRotation = parseInt(btn.dataset.rot);
        });
    });

    document.getElementById("btn-export").addEventListener("click", function () {
        var state = { v: 1, size: N, gen: gen, birth: birthRule, survive: surviveRule, edge: edgeMode, cells: [] };
        for (var i = 0; i < grid.length; i++) { if (grid[i]) state.cells.push(i); }
        navigator.clipboard.writeText(JSON.stringify(state)).then(function () {
            toast("copied " + state.cells.length + " cells to clipboard");
        }).catch(function () { toast("clipboard failed, check permissions"); });
    });

    document.getElementById("btn-import").addEventListener("click", function () {
        document.getElementById("import-modal").classList.remove("hidden");
    });

    document.getElementById("btn-import-no").addEventListener("click", function () {
        document.getElementById("import-modal").classList.add("hidden");
    });

    document.getElementById("btn-import-ok").addEventListener("click", function () {
        var raw = document.getElementById("import-text").value.trim();
        try {
            var state = JSON.parse(raw);
            if (!state.size || !Array.isArray(state.cells)) throw new Error("bad format");
            stopSim();
            initGrid(state.size);
            document.getElementById("grid-size").value = String(state.size);
            for (var i = 0; i < state.cells.length; i++) {
                if (state.cells[i] >= 0 && state.cells[i] < grid.length) {
                    grid[state.cells[i]] = 1;
                    cellAge[state.cells[i]] = 1;
                }
            }
            if (state.birth) { birthRule = state.birth; document.getElementById("rule-b").value = birthRule.join(","); }
            if (state.survive) { surviveRule = state.survive; document.getElementById("rule-s").value = surviveRule.join(","); }
            if (typeof state.gen === "number") gen = state.gen;
            if (state.edge) {
                edgeMode = state.edge;
                document.querySelectorAll("[data-edge]").forEach(function (b) {
                    b.classList.toggle("active", b.dataset.edge === edgeMode);
                });
            }
            refreshStats();
            fitCanvas();
            toast("imported " + state.cells.length + " cells");
        } catch (err) {
            toast("import failed, check the JSON");
        }
        document.getElementById("import-modal").classList.add("hidden");
        document.getElementById("import-text").value = "";
    });

    document.getElementById("btn-gridlines").addEventListener("click", function () {
        showLines = !showLines;
        render();
    });

    document.getElementById("btn-apply-rules").addEventListener("click", function () {
        var bStr = document.getElementById("rule-b").value;
        var sStr = document.getElementById("rule-s").value;
        birthRule = bStr.split(",").map(function (x) { return parseInt(x.trim()); }).filter(function (x) { return !isNaN(x) && x >= 0 && x <= 8; });
        surviveRule = sStr.split(",").map(function (x) { return parseInt(x.trim()); }).filter(function (x) { return !isNaN(x) && x >= 0 && x <= 8; });
        if (birthRule.length === 0) birthRule = [3];
        if (surviveRule.length === 0) surviveRule = [2, 3];
        toast("rules: B" + birthRule.join("") + "/S" + surviveRule.join(""));
    });

    function buildPatterns() {
        var container = document.getElementById("pattern-list");
        Object.keys(patterns).forEach(function (name) {
            var btn = document.createElement("button");
            btn.className = "pat-btn";
            btn.textContent = name;
            btn.title = patterns[name].tip;
            btn.addEventListener("click", function () {
                if (selectedPattern === name) {
                    selectedPattern = null;
                    btn.classList.remove("picked");
                    toast("pattern deselected");
                } else {
                    var prev = container.querySelector(".picked");
                    if (prev) prev.classList.remove("picked");
                    selectedPattern = name;
                    btn.classList.add("picked");
                    toast(name + ": " + patterns[name].tip);
                }
            });
            container.appendChild(btn);
        });
    }

    function buildThemes() {
        var container = document.getElementById("theme-swatches");
        themes.forEach(function (t, i) {
            var el = document.createElement("div");
            el.className = "swatch" + (i === 0 ? " on" : "");
            el.style.background = t.c;
            el.title = t.name;
            el.addEventListener("click", function () {
                cellColor = t.c;
                container.querySelectorAll(".swatch").forEach(function (s) { s.classList.remove("on"); });
                el.classList.add("on");
                render();
                renderSparkline();
                toast("theme: " + t.name);
            });
            container.appendChild(el);
        });
    }

    function toast(msg) {
        var box = document.getElementById("toast-box");
        var el = document.createElement("div");
        el.className = "toast";
        el.textContent = msg;
        box.appendChild(el);
        setTimeout(function () {
            el.classList.add("out");
            setTimeout(function () { if (el.parentNode) el.parentNode.removeChild(el); }, 250);
        }, 2200);
    }

    function fitCanvas() {
        var cs = cellSize();
        var dimCSS = Math.floor(cs * N);
        
        canvas.style.width = dimCSS + "px";
        canvas.style.height = dimCSS + "px";
        
        var dpr = window.devicePixelRatio || 1;
        canvas.width = dimCSS * dpr;
        canvas.height = dimCSS * dpr;
        
        ctx.scale(dpr, dpr);
        
        render();
        renderSparkline();
    }

    document.addEventListener("keydown", function (e) {
        if (e.target.tagName === "INPUT" || e.target.tagName === "TEXTAREA") return;

        if (e.key === " ") { e.preventDefault(); running ? stopSim() : startSim(); }
        if (e.key === "n" || e.key === "N") { stopSim(); stepGeneration(); render(); renderSparkline(); }
        if (e.key === "c" || e.key === "C") { clearAll(); }
        if (e.key === "r" || e.key === "R") { randomFill(); }
        if (e.key === "g" || e.key === "G") { showLines = !showLines; render(); }
        if ((e.key === "z" || e.key === "Z") && (e.ctrlKey || e.metaKey)) { e.preventDefault(); popUndo(); }
    });

    window.addEventListener("resize", fitCanvas);

    initGrid(N);
    buildPatterns();
    buildThemes();
    fitCanvas();
    toast("draw cells or pick a pattern, then hit run");
})();
