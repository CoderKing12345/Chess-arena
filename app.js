(() => {
  "use strict";

  const $ = (id) => document.getElementById(id);
  const game = new Chess();
  let mode = "computer";
  let flipped = false;
  let selected = null;
  let legalTargets = [];
  let history = [];
  let whiteTime = 600;
  let blackTime = 600;
  let clockTimer = null;
  let clockRunning = false;
  let gameOver = false;
  let computerBusy = false;
  let stockfishWorker = null;
  let stockfishReady = false;
  let pendingStockfishFen = null;
  let activeStockfishFen = null;
  let pendingPromotion = null;
  let reviewWorker = null;
  let reviewQueue = [];
  let reviewRows = [];
  let reviewCurrent = null;
  const defaultSettings = { theme: "classic", legal: true, lastMove: true, coordinates: true, confirmResign: true, reducedMotion: false };
  let preferences = loadPreferences();

  function loadPreferences() {
    try { return { ...defaultSettings, ...JSON.parse(localStorage.getItem("chessArenaSettings") || "{}") }; }
    catch (_) { return { ...defaultSettings }; }
  }
  function savePreferences() {
    localStorage.setItem("chessArenaSettings", JSON.stringify(preferences));
    applyPreferences();
    if ($("settings-saved")) { $("settings-saved").textContent = "Saved"; window.setTimeout(() => { if ($("settings-saved")) $("settings-saved").textContent = "Settings saved automatically"; }, 1400); }
  }
  function applyPreferences() {
    document.body.dataset.boardTheme = preferences.theme;
    document.body.classList.toggle("reduce-motion", !!preferences.reducedMotion);
    document.querySelectorAll(".theme-option").forEach(button => button.setAttribute("aria-pressed", String(button.dataset.theme === preferences.theme)));
    const controls = { legal: "setting-legal", lastMove: "setting-lastmove", coordinates: "setting-coordinates", confirmResign: "setting-confirm-resign", reducedMotion: "setting-reduced-motion" };
    Object.entries(controls).forEach(([key,id]) => { if ($(id)) $(id).checked = !!preferences[key]; });
    renderBoard();
  }
  function initSettings() {
    document.querySelectorAll(".theme-option").forEach(button => button.addEventListener("click", () => { preferences.theme = button.dataset.theme; savePreferences(); }));
    const controls = { legal: "setting-legal", lastMove: "setting-lastmove", coordinates: "setting-coordinates", confirmResign: "setting-confirm-resign", reducedMotion: "setting-reduced-motion" };
    Object.entries(controls).forEach(([key,id]) => $(id)?.addEventListener("change", event => { preferences[key] = event.target.checked; savePreferences(); }));
    $("reset-settings")?.addEventListener("click", () => { preferences = { ...defaultSettings }; savePreferences(); });
    applyPreferences();
  }

  function requestStockfishMove() {
    if (!stockfishWorker || gameOver) return;
    const fen = game.fen();
    pendingStockfishFen = fen;

    if (!stockfishReady) {
      setStatus("Loading chess engine…");
      return;
    }

    activeStockfishFen = fen;
    pendingStockfishFen = null;
    stockfishWorker.postMessage(`position fen ${fen}`);
    stockfishWorker.postMessage("go depth 10");
  }

  function initStockfish() {
    if (stockfishWorker) return;

    try {
      stockfishWorker = new Worker("./stockfish/stockfish-nnue-16-single.js");

      stockfishWorker.onmessage = (event) => {
        const line = String(event.data || "");

        if (line === "uciok") {
          stockfishWorker.postMessage("isready");
          return;
        }

        if (line === "readyok") {
          stockfishReady = true;
          setStatus("Stockfish engine ready!");

          if (pendingStockfishFen) {
            activeStockfishFen = pendingStockfishFen;
            pendingStockfishFen = null;
            stockfishWorker.postMessage(`position fen ${activeStockfishFen}`);
            stockfishWorker.postMessage("go depth 10");
          }
          return;
        }

        if (line.startsWith("bestmove ")) {
          const uciMove = line.split(/\s+/)[1];

          if (!uciMove || uciMove === "(none)") {
            computerBusy = false;
            return;
          }

          if (activeStockfishFen !== game.fen() || gameOver) {
            computerBusy = false;
            return;
          }

          const from = uciMove.slice(0, 2);
          const to = uciMove.slice(2, 4);
          const promotion = uciMove[4] || "q";
          computerBusy = false;
          makeMove(from, to, promotion);
        }
      };

      stockfishWorker.onerror = (error) => {
        console.error("Stockfish loading error:", error);
        stockfishReady = false;
        computerBusy = false;
        setStatus("Stockfish failed to load. Check the engine files and refresh.");
      };

      stockfishWorker.postMessage("uci");
    } catch (error) {
      console.error("Stockfish error:", error);
      setStatus("Could not start Stockfish.");
    }
  }

  const pieces = {
    w: { k: "♔", q: "♕", r: "♖", b: "♗", n: "♘", p: "♙" },
    b: { k: "♚", q: "♛", r: "♜", b: "♝", n: "♞", p: "♟" }
  };

  const readStats = () => {
    try {
      return JSON.parse(localStorage.getItem("chessArenaStats") || '{"games":0,"wins":0,"draws":0,"streak":0,"losses":0}');
    } catch (_) {
      return { games: 0, wins: 0, draws: 0, streak: 0, losses: 0 };
    }
  };
  let stats = readStats();

  function saveStats() {
    localStorage.setItem("chessArenaStats", JSON.stringify(stats));
    updateStats();
  }

  function updateStats() {
    const values = {
      "stat-games": stats.games,
      "stat-wins": stats.wins,
      "stat-draws": stats.draws,
      "stat-streak": stats.streak,
      "profile-games": stats.games,
      "profile-wins": stats.wins,
      "profile-draws": stats.draws,
      "profile-losses": stats.losses
    };
    Object.entries(values).forEach(([id, value]) => { if ($(id)) $(id).textContent = value; });
  }

  function setStatus(message) {
    if ($("game-status")) $("game-status").textContent = message;
  }

  function formatTime(seconds) {
    const safe = Math.max(0, seconds);
    return `${Math.floor(safe / 60)}:${String(safe % 60).padStart(2, "0")}`;
  }

  function updateClocks() {
    if ($("white-clock")) $("white-clock").textContent = formatTime(whiteTime);
    if ($("black-clock")) $("black-clock").textContent = formatTime(blackTime);
    $("white-clock")?.classList.toggle("active-clock", clockRunning && game.turn() === "w");
    $("black-clock")?.classList.toggle("active-clock", clockRunning && game.turn() === "b");
  }

  function stopClock() {
    if (clockTimer) clearInterval(clockTimer);
    clockTimer = null;
    clockRunning = false;
    updateClocks();
  }

  function startClock() {
    if (clockTimer || gameOver) return;
    clockRunning = true;
    clockTimer = setInterval(() => {
      if (gameOver) return stopClock();
      if (game.turn() === "w") whiteTime--;
      else blackTime--;
      updateClocks();
      if (whiteTime <= 0 || blackTime <= 0) {
        stopClock();
        finishGame(whiteTime <= 0 ? "Black wins on time." : "White wins on time.", whiteTime <= 0 ? "b" : "w");
      }
    }, 1000);
    updateClocks();
  }

  function squareName(row, col) {
    return "abcdefgh"[col] + (8 - row);
  }

  function renderBoard() {
    const board = $("chessboard");
    if (!board) return;
    board.innerHTML = "";
    const position = game.board();
    const lastMove = preferences.lastMove ? game.history({ verbose: true }).slice(-1)[0] : null;
    for (let displayRow = 0; displayRow < 8; displayRow++) {
      for (let displayCol = 0; displayCol < 8; displayCol++) {
        const row = flipped ? 7 - displayRow : displayRow;
        const col = flipped ? 7 - displayCol : displayCol;
        const square = document.createElement("button");
        const name = squareName(row, col);
        const piece = position[row][col];
        square.type = "button";
        square.className = `square ${(row + col) % 2 ? "dark" : "light"}`;
        square.dataset.square = name;
        square.setAttribute("role", "gridcell");
        square.setAttribute("aria-label", `${name}${piece ? " " + (piece.color === "w" ? "white " : "black ") + piece.type : ""}`);
        if (piece) {
          const span = document.createElement("span");
          span.className = `piece ${piece.color === "w" ? "white-piece" : "black-piece"}`;
          const pieceNames = {
  k: "king",
  q: "queen",
  r: "rook",
  b: "bishop",
  n: "knight",
  p: "pawn"
};

const pieceCode = piece.color + piece.type.toUpperCase();
span.innerHTML = `<img src="https://raw.githubusercontent.com/lichess-org/lila/master/public/piece/cburnett/${pieceCode}.svg" alt="${piece.type}">`;
          square.appendChild(span);
        }
        if (selected === name) square.classList.add("selected");
        if (preferences.legal && legalTargets.includes(name)) square.classList.add("legal-target");
        if (lastMove && (lastMove.from === name || lastMove.to === name)) square.classList.add("last-move");
        if (preferences.coordinates && ((displayCol === 0) || (displayRow === 7))) {
          const coord = document.createElement("span"); coord.className = "coord";
          coord.textContent = displayRow === 7 ? (flipped ? "hgfedcba"[displayCol] : "abcdefgh"[displayCol]) : (displayCol === 0 ? String(flipped ? displayRow + 1 : 8 - displayRow) : "");
          square.appendChild(coord);
        }
        if (game.in_check() && piece?.type === "k" && piece.color === game.turn()) square.classList.add("in-check");
        square.addEventListener("click", () => onSquareClick(name));
        board.appendChild(square);
      }
    }
  }

  function renderMoves() {
    const list = $("move-list");
    if (!list) return;
    const moves = game.history();
    $("move-count").textContent = `${moves.length} ${moves.length === 1 ? "move" : "moves"}`;
    if (!moves.length) {
      list.innerHTML = '<div class="empty-moves">Your moves will appear here.</div>';
      return;
    }
    list.innerHTML = "";
    for (let i = 0; i < moves.length; i += 2) {
      const row = document.createElement("div");
      row.className = "move-row";
      const number = document.createElement("span");
      number.textContent = `${Math.floor(i / 2) + 1}.`;
      const white = document.createElement("span");
      white.textContent = moves[i];
      const black = document.createElement("span");
      black.textContent = moves[i + 1] || "";
      row.append(number, white, black);
      list.appendChild(row);
    }
    list.scrollTop = list.scrollHeight;
  }

 function openPromotionChooser(from, to) {
  pendingPromotion = { from, to };
  const modal = $("promotion-modal");
  const options = $("promotion-options");
  if (!modal || !options) {
    setStatus("Promotion chooser could not load. Please refresh.");
    pendingPromotion = null;
    return;
  }

  options.replaceChildren();
  const color = game.turn();
  const choices = [
    ["q", "Queen", "♕", "♛"],
    ["r", "Rook", "♖", "♜"],
    ["b", "Bishop", "♗", "♝"],
    ["n", "Knight", "♘", "♞"]
  ];

  choices.forEach(([piece, name, whiteGlyph, blackGlyph]) => {
    const button = document.createElement("button");
    button.type = "button";
    button.title = name;
    button.setAttribute("aria-label", name);
    button.className = "promotion-choice";
    const icon = document.createElement("span");
    icon.className = "promotion-piece-icon";
    icon.textContent = color === "w" ? whiteGlyph : blackGlyph;
    const label = document.createElement("span");
    label.className = "promotion-piece-name";
    label.textContent = name;
    button.append(icon, label);
    button.addEventListener("click", () => {
      const pending = pendingPromotion;
      pendingPromotion = null;
      modal.classList.add("hidden");
      if (pending) makeMove(pending.from, pending.to, piece);
    });
    options.appendChild(button);
  });

  modal.classList.remove("hidden");
}

 function onSquareClick(square) {
  if (gameOver || computerBusy || pendingPromotion || (mode === "computer" && game.turn() === "b")) return;

  const piece = game.get(square);

  if (selected && legalTargets.includes(square)) {
    const movingPiece = game.get(selected);

    if (
      movingPiece?.type === "p" &&
      (square[1] === "8" || square[1] === "1")
    ) {
      openPromotionChooser(selected, square);
      return;
    }

    makeMove(selected, square);
    return;
  }

  if (piece && piece.color === game.turn()) {
    selected = square;
    legalTargets = game.moves({ square, verbose: true }).map(move => move.to);
  } else {
    selected = null;
    legalTargets = [];
  }

  renderBoard();
}

  function makeMove(from, to, promotion = "q") {
    let move;
    try { move = game.move({ from, to, promotion }); } catch (_) { move = null; }
    if (!move) return;
    pendingPromotion = null;
    $("promotion-modal")?.classList.add("hidden");
    history.push(move);
    selected = null;
    legalTargets = [];
    if (!clockRunning) startClock();
    renderBoard();
    renderMoves();
    updatePlayerLabels();
    if (game.game_over()) {
      const winner = game.in_checkmate() ? (game.turn() === "w" ? "b" : "w") : null;
      finishGame(game.in_checkmate() ? `${winner === "w" ? "White" : "Black"} wins by checkmate!` :
        game.in_stalemate() ? "Draw by stalemate." : "Game drawn.", winner);
      return;
    }
    setStatus(game.in_check() ? "Check! Protect your king." : `${game.turn() === "w" ? "White" : "Black"} to move.`);
    if (mode === "computer" && game.turn() === "b") {
      computerBusy = true;
      setStatus("Computer is thinking…");
      window.setTimeout(computerMove, 450);
    }
  }

function computerMove() {
  if (gameOver || mode !== "computer" || game.turn() !== "b") {
    computerBusy = false;
    return;
  }

  requestStockfishMove();
}
  function updatePlayerLabels() {
    if ($("player-name")) $("player-name").textContent = mode === "computer" ? "You" : "White";
    if ($("opponent-name")) $("opponent-name").textContent = mode === "computer" ? "Chess Arena AI" : "Black";
    if ($("player-sub")) $("player-sub").textContent = mode === "computer" ? "White pieces" : "White pieces";
    if ($("opponent-sub")) $("opponent-sub").textContent = mode === "computer" ? "Computer opponent" : "Black pieces";
  }

  function finishGame(message, winnerColor) {
    if (gameOver) return;
    gameOver = true;
    computerBusy = false;
    stopClock();
    stats.games++;
    if (!winnerColor) {
      stats.draws++;
      stats.streak = 0;
    } else if (winnerColor === "w") {
      stats.wins++;
      stats.streak++;
    } else {
      stats.losses++;
      stats.streak = 0;
    }
    saveStats();
    setStatus(message);
    if ($("result-title")) $("result-title").textContent = winnerColor ? `${winnerColor === "w" ? "White" : "Black"} wins!` : "It's a draw!";
    if ($("result-description")) $("result-description").textContent = message;
    $("result-modal")?.classList.remove("hidden");
  }

  function reviewGame() {
    const sans = game.history();
    if (!sans.length) { $("review-panel")?.classList.remove("hidden"); $("review-summary").textContent = "Play at least one move before requesting a review."; return; }
    $("review-panel")?.classList.remove("hidden");
    $("review-results").replaceChildren();
    $("review-summary").textContent = "Stockfish is analysing each position. This can take a little while.";
    $("review-progress").textContent = `0 / ${sans.length}`;
    try {
      if (reviewWorker) reviewWorker.terminate();
      reviewWorker = new Worker("./stockfish/stockfish-nnue-16-single.js");
    } catch (error) { $("review-summary").textContent = "Could not start Stockfish. Check that the engine files are available."; return; }
    const replay = new Chess();
    reviewQueue = []; reviewRows = [];
    const verbose = game.history({ verbose: true });
    sans.forEach((san, index) => { replay.move(san); reviewQueue.push({ fen: replay.fen(), san, move: verbose[index], index }); });
    reviewCurrent = null;
    reviewWorker.onmessage = event => {
      const line = String(event.data || "");
      if (line === "uciok") { reviewWorker.postMessage("isready"); return; }
      if (line === "readyok") { analyseNextReviewPosition(); return; }
      if (line.startsWith("info ") && /\bdepth 12\b/.test(line)) {
        const cp = line.match(/\bscore cp (-?\d+)/); const mate = line.match(/\bscore mate (-?\d+)/);
        if (cp) reviewCurrent.eval = Number(cp[1]) / 100;
        if (mate) reviewCurrent.eval = Number(mate[1]) > 0 ? 10 : -10;
      }
      if (line.startsWith("bestmove ") && reviewCurrent) {
        const item = reviewCurrent.item;
        const whiteEval = (item.fen.split(" ")[1] === "w" ? 1 : -1) * (reviewCurrent.eval ?? 0);
        const previous = reviewRows.length ? reviewRows[reviewRows.length - 1].whiteEval : 0;
        const moverLoss = item.move.color === "w" ? previous - whiteEval : whiteEval - previous;
        const loss = Math.max(0, moverLoss) * 100;
        const grade = loss <= 12 ? "Excellent" : loss <= 35 ? "Good" : loss <= 75 ? "Inaccuracy" : loss <= 150 ? "Mistake" : "Blunder";
        reviewRows.push({ san: item.san, color: item.move.color, whiteEval, grade, loss: Math.round(loss) });
        const row = document.createElement("div"); row.className = "review-move";
        const number = document.createElement("span"); number.textContent = `${Math.floor(item.index / 2) + 1}${item.move.color === "w" ? "." : "..."}`;
        const san = document.createElement("strong"); san.textContent = item.san;
        const result = document.createElement("span"); result.className = `review-grade grade-${grade.toLowerCase()}`; result.textContent = `${grade} · ${loss} cp`;
        row.append(number, san, result); $("review-results").appendChild(row);
        $("review-progress").textContent = `${reviewRows.length} / ${sans.length}`;
        reviewCurrent = null; analyseNextReviewPosition();
      }
    };
    reviewWorker.onerror = () => { $("review-summary").textContent = "Stockfish could not complete the analysis. Please check the engine files and try again."; };
    reviewWorker.postMessage("uci");
  }
  function analyseNextReviewPosition() {
    if (!reviewQueue.length) {
      const counts = { Excellent: 0, Good: 0, Inaccuracy: 0, Mistake: 0, Blunder: 0 };
      reviewRows.forEach(row => counts[row.grade]++);
      $("review-summary").textContent = `Analysis complete · ${counts.Excellent} excellent, ${counts.Good} good, ${counts.Inaccuracy} inaccuracies, ${counts.Mistake} mistakes, ${counts.Blunder} blunders. Scores are approximate engine-based estimates.`;
      $("review-progress").textContent = "Complete";
      reviewWorker?.terminate(); reviewWorker = null; return;
    }
    reviewCurrent = { item: reviewQueue.shift(), eval: 0 };
    reviewWorker.postMessage(`position fen ${reviewCurrent.item.fen}`);
    reviewWorker.postMessage("go depth 12");
  }

  function newGame() {
    game.reset();
    history = [];
    selected = null;
    legalTargets = [];
    gameOver = false;
    computerBusy = false;
    stopClock();
    const minutes = Number($("time-control")?.value || 10);
    whiteTime = minutes * 60;
    blackTime = minutes * 60;
    $("result-modal")?.classList.add("hidden");
    setStatus("Your turn. Make a move.");
    updateClocks();
    updatePlayerLabels();
    renderBoard();
    renderMoves();
  }

  function changeMode(nextMode) {
    mode = nextMode;
    document.querySelectorAll(".mode-card").forEach(card => card.classList.toggle("selected", card.dataset.mode === mode));
    $("online-controls")?.classList.toggle("hidden", mode !== "online");
    if (mode === "online") {
      setStatus("Online rooms need Supabase configuration. Local and computer games are ready.");
      $("room-status").textContent = "Online multiplayer is not configured yet. Use computer or local mode for now.";
    } else {
      setStatus(mode === "computer" ? "Play against the computer. White moves first." : "Two players share this device.");
    }
    newGame();
  }

  function switchView(view) {
    document.querySelectorAll(".view").forEach(el => el.classList.remove("active-view"));
    $(`${view}-view`)?.classList.add("active-view");
    document.querySelectorAll(".nav-item").forEach(el => el.classList.toggle("active", el.dataset.view === view));
  }

  initSettings();
  document.querySelectorAll(".nav-item").forEach(button => button.addEventListener("click", () => switchView(button.dataset.view)));
  document.querySelectorAll(".mode-card").forEach(button => button.addEventListener("click", () => changeMode(button.dataset.mode)));
  $("flip-board")?.addEventListener("click", () => { flipped = !flipped; renderBoard(); });
  $("new-game")?.addEventListener("click", newGame);
  $("start-game")?.addEventListener("click", newGame);
  $("result-new-game")?.addEventListener("click", newGame);
  $("time-control")?.addEventListener("change", newGame);
  $("undo-move")?.addEventListener("click", () => {
    if (gameOver) return;
    game.undo();
    if (mode === "computer" && game.turn() === "b") game.undo();
    history = [];
    selected = null;
    legalTargets = [];
    renderBoard();
    renderMoves();
    setStatus("Last move undone.");
  });
  $("resign")?.addEventListener("click", () => {
    if (gameOver) return;
    if (preferences.confirmResign && !window.confirm("Are you sure you want to resign this game?")) return;
    finishGame("You resigned. Black wins.", "b");
  });
  $("review-game")?.addEventListener("click", reviewGame);
  $("offer-draw")?.addEventListener("click", () => setStatus("Draw offer noted. In a local game, agree with the other player."));
  $("copy-pgn")?.addEventListener("click", async () => {
    try {
      await navigator.clipboard.writeText(game.pgn());
      setStatus("PGN copied to clipboard.");
    } catch (_) {
      setStatus("Clipboard access is unavailable in this browser.");
    }
  });
  $("create-room")?.addEventListener("click", () => setStatus("Online multiplayer is not configured yet."));
  $("join-room")?.addEventListener("click", () => setStatus("Online multiplayer is not configured yet."));

   let creatingAccount = false;

  $("forgot-password")?.addEventListener("click", () => {
  $("auth-form").classList.add("hidden");
  $("auth-switch").classList.add("hidden");
  $("forgot-password").classList.add("hidden");
  $("recovery-panel").classList.remove("hidden");
  $("auth-title").textContent = "Reset your password";
  $("auth-description").textContent = "Enter your email to receive a recovery code.";
  $("auth-message").textContent = "";
});

$("send-recovery-code")?.addEventListener("click", async () => {
  const email = $("recovery-email").value.trim();
  const message = $("auth-message");
  const client = window.chessSupabase;

  if (!email) {
    message.textContent = "Please enter your email.";
    return;
  }

  const { error } = await client.auth.resetPasswordForEmail(email);

  if (error) {
    message.textContent = error.message;
    return;
  }

  $("recovery-code-step").classList.remove("hidden");
  $("recovery-password-step").classList.add("hidden");
  message.textContent = "Recovery code sent! Check your email.";
});

$("verify-recovery-code")?.addEventListener("click", async () => {
  const email = $("recovery-email").value.trim();
  const token = $("recovery-code").value.trim();
  const message = $("auth-message");

  if (!email || !/^\d{7}$/.test(token)) {
    message.textContent = "Enter your email and valid 7-digit code.";
    return;
  }

  const { error } = await window.chessSupabase.auth.verifyOtp({
    email,
    token,
    type: "recovery"
  });

  if (error) {
    message.textContent = error.message;
    return;
  }

  $("recovery-code-step").classList.add("hidden");
  $("recovery-password-step").classList.remove("hidden");
  message.textContent = "Code verified! Set your new password.";
});

$("save-new-password")?.addEventListener("click", async () => {
  const password = $("recovery-new-password").value;
  const confirmPassword = $("recovery-confirm-password").value;
  const message = $("auth-message");

  if (password.length < 6) {
    message.textContent = "Password must be at least 6 characters.";
    return;
  }

  if (password !== confirmPassword) {
    message.textContent = "Passwords do not match.";
    return;
  }

  const { error } = await window.chessSupabase.auth.updateUser({
    password
  });

  if (error) {
    message.textContent = error.message;
    return;
  }

  await window.chessSupabase.auth.signOut();

  $("recovery-panel").classList.add("hidden");
  $("auth-form").classList.remove("hidden");
  $("auth-switch").classList.remove("hidden");
  $("forgot-password").classList.remove("hidden");
  $("auth-title").textContent = "Sign in";
  $("auth-description").textContent = "Your password has been updated. Sign in with your new password.";
  message.textContent = "Password changed successfully!";
});
document.querySelectorAll("[data-toggle-password]").forEach((button) => {
  button.addEventListener("click", () => {
    const input = document.getElementById(button.dataset.togglePassword);

    if (!input) return;

    const showing = input.type === "text";
    input.type = showing ? "password" : "text";
    button.textContent = showing ? "Show" : "Hide";
    button.setAttribute("aria-label", showing ? "Show password" : "Hide password");
  });
});
  function updateAccountUI(user) {
    const username = user?.user_metadata?.username || user?.email?.split("@")[0] || "Guest player";

    $("account-label").textContent = user ? username : "Guest player";
    $("profile-name").textContent = username;
    $("profile-email").textContent = user?.email || "Sign in to connect your account.";

    $("auth-open")?.classList.toggle("hidden", !!user);
    $("signout")?.classList.toggle("hidden", !user);
  }

  $("auth-open")?.addEventListener("click", () => {
    creatingAccount = false;
    $("auth-title").textContent = "Sign in";
    $("auth-submit").textContent = "Sign in";
    $("auth-switch").textContent = "Create an account";
    $("username-label")?.classList.add("hidden");
    $("auth-username")?.classList.add("hidden");
    $("auth-message").textContent = "";
    $("auth-modal")?.classList.remove("hidden");
  });

  $("auth-close")?.addEventListener("click", () => {
    $("auth-modal")?.classList.add("hidden");
  });

  $("auth-switch")?.addEventListener("click", () => {
    creatingAccount = !creatingAccount;

    $("auth-title").textContent = creatingAccount ? "Create an account" : "Sign in";
    $("auth-submit").textContent = creatingAccount ? "Create account" : "Sign in";
    $("auth-switch").textContent = creatingAccount
      ? "Already have an account? Sign in"
      : "Create an account";

    $("username-label")?.classList.toggle("hidden", !creatingAccount);
    $("auth-username")?.classList.toggle("hidden", !creatingAccount);
    $("auth-username").required = creatingAccount;
    $("auth-password").autocomplete = creatingAccount ? "new-password" : "current-password";
    $("auth-message").textContent = "";
  });

  $("auth-form")?.addEventListener("submit", async (event) => {
    event.preventDefault();

    const client = window.chessSupabase;
    const email = $("auth-email").value.trim();
    const password = $("auth-password").value;
    const username = $("auth-username").value.trim();

    if (!client) {
      $("auth-message").textContent = "Supabase could not load. Check your configuration file.";
      return;
    }

    $("auth-submit").disabled = true;
    $("auth-message").textContent = "Please wait...";

    try {
      let result;

      if (creatingAccount) {
        if (username.length < 3) {
          $("auth-message").textContent = "Username must be at least 3 characters.";
          return;
        }

        result = await client.auth.signUp({
          email,
          password,
          options: { data: { username } }
        });
      } else {
        result = await client.auth.signInWithPassword({ email, password });
      }

      if (result.error) {
        $("auth-message").textContent = result.error.message;
      } else if (creatingAccount && !result.data.session) {
        $("auth-message").textContent = "Account created! Check your email for the confirmation link.";
      } else {
        updateAccountUI(result.data.user);
        $("auth-message").textContent = "Signed in successfully!";
        $("auth-modal")?.classList.add("hidden");
        setStatus("Your account is connected.");
      }
    } catch (error) {
      $("auth-message").textContent = "Something went wrong. Please try again.";
    } finally {
      $("auth-submit").disabled = false;
    }
  });

  $("signout")?.addEventListener("click", async () => {
    const { error } = await window.chessSupabase.auth.signOut();

    if (error) {
      setStatus(error.message);
    } else {
      updateAccountUI(null);
      setStatus("You have signed out.");
    }
  });

  window.chessSupabase.auth.getSession().then(({ data, error }) => {
    if (!error) updateAccountUI(data.session?.user || null);
  });

  window.chessSupabase.auth.onAuthStateChange((_event, session) => {
    updateAccountUI(session?.user || null);
  });
  $("reset-stats")?.addEventListener("click", () => {
    stats = { games: 0, wins: 0, draws: 0, streak: 0, losses: 0 };
    saveStats();
  });

  const lessons = {
    pieces: {
      title: "Know your pieces",
      level: "BEGINNER · LESSON 1 OF 6",
      intro: "Every chess piece moves in its own way. Learn these six simple rules first.",
      steps: [
        ["King", "Moves 1 square in any direction. Keep it safe because losing your king means losing the game."],
        ["Queen", "Moves any number of squares straight or diagonally. It is your most powerful piece."],
        ["Rook", "Moves any number of squares up, down, left or right. It does not move diagonally."],
        ["Bishop", "Moves any number of squares diagonally. Each bishop stays on the same colour of squares."],
        ["Knight", "Moves in an L-shape: 2 squares one way, then 1 square sideways. It can jump over pieces."],
        ["Pawn", "Usually moves 1 square forward. From its starting square, it may move 2. It captures 1 square diagonally."]
      ],
      example: "Example: If your knight is blocked by other pieces, it can still jump over them. A rook cannot do that.",
      tip: "Easy memory trick: Rook = straight lines, bishop = diagonals, queen = both, knight = L-shape.",
      question: "Which piece can jump over other pieces?",
      choices: ["Bishop", "Knight", "Rook"],
      answer: 1,
      explain: "Correct answer: Knight. It is the only chess piece that can jump over other pieces."
    },
    special: {
      title: "Three special rules",
      level: "BEGINNER · LESSON 2 OF 6",
      intro: "Most moves are simple, but chess has three special rules. Here is what each one means.",
      steps: [
        ["Castling", "Move your king 2 squares toward a rook. That rook moves to the square next to the king. This can help protect your king."],
        ["When can you castle?", "The king and that rook must not have moved before. The squares between them must be empty. Your king cannot be in check or move through an attacked square."],
        ["En passant", "If an enemy pawn moves 2 squares and lands beside your pawn, you may capture it as if it moved only 1 square. You must do this immediately on your next move."],
        ["Pawn promotion", "When a pawn reaches the far end of the board, it changes into a queen, rook, bishop or knight. You choose the piece."]
      ],
      example: "Example: A pawn reaches the last row. You can choose a queen to make it powerful, or a knight if that move gives a useful attack.",
      tip: "Remember: promotion is not automatic to a queen. You get to choose the new piece.",
      question: "What happens when a pawn reaches the far end of the board?",
      choices: ["It is removed", "It must promote", "It becomes a king"],
      answer: 1,
      explain: "Correct answer: It must promote. Choose a queen, rook, bishop or knight."
    },
    opening: {
      title: "Build a good opening",
      level: "BEGINNER · LESSON 3 OF 6",
      intro: "The opening is the first part of a chess game. Your goal is to get your pieces ready and keep your king safe.",
      steps: [
        ["1. Fight for the centre", "Try to control the middle squares. Pieces near the centre can reach more parts of the board."],
        ["2. Develop your pieces", "Bring your knights and bishops out from their starting squares so they can help."],
        ["3. Keep your king safe", "Castle when it is legal and useful. This often moves your king to a safer place."],
        ["4. Do not waste moves", "Avoid moving the same piece again and again without a good reason. Try not to bring your queen out too early."]
      ],
      example: "A simple plan: move a centre pawn, develop a knight, develop a bishop, then look for a safe chance to castle.",
      tip: "Before each opening move, ask: Does this help my centre, develop a piece, or protect my king?",
      question: "Which is a good opening habit?",
      choices: ["Develop your knights and bishops", "Move the same piece again and again", "Bring your queen out immediately"],
      answer: 0,
      explain: "Correct answer: Develop your knights and bishops. They help control useful squares and prepare you to castle."
    },
    fork: {
      title: "Find a fork",
      level: "TACTICS · LESSON 4 OF 6",
      intro: "A fork is one move that attacks two or more enemy pieces at the same time.",
      steps: [
        ["1. Look for targets", "Check whether two enemy pieces are close enough for one of your pieces to attack both."],
        ["2. Find a checking move", "A fork that gives check can be especially strong. Your opponent must answer the check first."],
        ["3. Win a piece", "Your opponent may save one target, but the other target might be left undefended."]
      ],
      example: "Imagine your knight moves to a square where it attacks the enemy king and queen. The king must get out of check, so you may win the queen next.",
      tip: "Before moving, ask: Can this piece attack two enemy targets at once?",
      question: "What is a fork?",
      choices: ["One move that attacks two or more targets", "A move that protects your king", "A move that swaps two pieces"],
      answer: 0,
      explain: "Correct answer: One move that attacks two or more targets. Your opponent may not be able to save them both."
    },
    center: {
      title: "Control the centre",
      level: "STRATEGY · LESSON 5 OF 6",
      intro: "The centre is the middle of the chessboard. Controlling it gives your pieces more space and more choices.",
      steps: [
        ["1. Know the centre", "The four middle squares are important: e4, d4, e5 and d5."],
        ["2. Use pawns and pieces", "Pawns can occupy or control central squares. Knights and bishops can help control them too."],
        ["3. Keep your pieces active", "A piece near the centre can often move to either side of the board more quickly."]
      ],
      example: "A knight near the centre can usually reach more squares than a knight stuck in a corner.",
      tip: "Do not move a pawn just because it points toward the centre. First check that the move is safe.",
      question: "Why is controlling the centre useful?",
      choices: ["It makes the board smaller", "It gives pieces more influence and choices", "It stops the opponent from castling"],
      answer: 1,
      explain: "Correct answer: It gives pieces more influence and choices. Your pieces can reach more areas of the board."
    },
    safety: {
      title: "Keep your king safe",
      level: "STRATEGY · LESSON 6 OF 6",
      intro: "Your king is the most important piece. You must protect it while looking for threats from your opponent.",
      steps: [
        ["1. Castle when you can", "Castling often moves your king away from the centre and brings a rook into the game."],
        ["2. Watch open lines", "Rooks and queens can attack along open rows and columns. Bishops attack along diagonals."],
        ["3. Notice threats", "Look for enemy pieces aiming at your king. Do not ignore checks or pieces that could give check next."],
        ["4. Think before moving", "Ask what your opponent could do after your move. Make sure you are not leaving your king or a valuable piece in danger."]
      ],
      example: "Before you move your queen, check whether your opponent could use that turn to give your king check.",
      tip: "A useful habit: after your opponent moves, pause and ask, 'What are they attacking?'",
      question: "What is a common way to improve king safety in the opening?",
      choices: ["Castle when it is legal and useful", "Move the king toward the centre", "Ignore checks"],
      answer: 0,
      explain: "Correct answer: Castle when it is legal and useful. It often puts your king in a safer position."
    }
  };

  document.querySelectorAll("[data-lesson]").forEach((button) => {
    button.addEventListener("click", () => {
      const lesson = lessons[button.dataset.lesson];
      const panel = $("lesson-detail");
      if (!lesson || !panel) return;

      panel.replaceChildren();
      const eyebrow = document.createElement("p");
      eyebrow.className = "eyebrow";
      eyebrow.textContent = lesson.level;
      const heading = document.createElement("h2");
      heading.textContent = lesson.title;
      const intro = document.createElement("p");
      intro.className = "lesson-intro";
      intro.textContent = lesson.intro;

      const stepsTitle = document.createElement("h3");
      stepsTitle.className = "lesson-section-title";
      stepsTitle.textContent = "Learn it step by step";
      const stepsList = document.createElement("div");
      stepsList.className = "lesson-steps";
      lesson.steps.forEach(([title, description], index) => {
        const step = document.createElement("article");
        step.className = "lesson-step";
        const stepNumber = document.createElement("span");
        stepNumber.className = "lesson-step-number";
        stepNumber.textContent = String(index + 1);
        const content = document.createElement("div");
        const stepTitle = document.createElement("h4");
        stepTitle.textContent = title;
        const stepText = document.createElement("p");
        stepText.textContent = description;
        content.append(stepTitle, stepText);
        step.append(stepNumber, content);
        stepsList.appendChild(step);
      });

      const example = document.createElement("p");
      example.className = "lesson-example";
      example.textContent = `Example: ${lesson.example}`;
      const tip = document.createElement("p");
      tip.className = "lesson-tip";
      tip.textContent = `Remember: ${lesson.tip}`;

      const quizTitle = document.createElement("h3");
      quizTitle.className = "lesson-question";
      quizTitle.textContent = `Quick check: ${lesson.question}`;
      const choices = document.createElement("div");
      choices.className = "lesson-choices";
      const feedback = document.createElement("p");
      feedback.className = "lesson-feedback";
      feedback.setAttribute("aria-live", "polite");

      lesson.choices.forEach((choice, index) => {
        const option = document.createElement("button");
        option.type = "button";
        option.className = "tool-button lesson-choice";
        option.textContent = choice;
        option.addEventListener("click", () => {
          const correct = index === lesson.answer;
          feedback.textContent = correct
            ? `✓ Correct! ${lesson.explain}`
            : `Not quite. Hint: ${lesson.tip}`;
          feedback.classList.toggle("correct", correct);
          feedback.classList.toggle("incorrect", !correct);
          if (correct) {
            choices.querySelectorAll("button").forEach((item) => { item.disabled = true; });
          }
        });
        choices.appendChild(option);
      });

      panel.append(eyebrow, heading, intro, stepsTitle, stepsList, example, tip, quizTitle, choices, feedback);
      panel.scrollIntoView({ behavior: "smooth", block: "nearest" });
    });
  });

  if (typeof Chess === "undefined") {
    setStatus("Chess library failed to load. Check your internet connection and refresh.");
  } else {
    updateStats();
    updateClocks();
    updatePlayerLabels();
    renderBoard();
    renderMoves();
    initStockfish();
  }
})();
