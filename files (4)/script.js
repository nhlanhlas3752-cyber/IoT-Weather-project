/* ═══════════════════════════════════════════════════════════════
   ArduinoSense IoT Dashboard — script.js
   ─────────────────────────────────────────────────────────────
   Sections:
     1. Firebase Configuration
     2. State & Constants
     3. Chart Initialisation (Chart.js)
     4. Firebase Listener (real-time data ingestion)
     5. UI Update Functions
     6. Alert System
     7. AI Prediction Engine (client-side linear regression)
     8. Session Stats Tracker
     9. Clock & Utility Helpers
    10. Simulation Mode (demo data when Firebase is offline)
   ═══════════════════════════════════════════════════════════════ */


/* ──────────────────────────────────────────────────────────────
   1. FIREBASE CONFIGURATION
   ──────────────────────────────────────────────────────────────
   Replace the placeholder values below with your own Firebase
   project credentials from:
   https://console.firebase.google.com → Project Settings → SDK
   ────────────────────────────────────────────────────────────── */
const firebaseConfig = {
  apiKey:            "AIzaSyDpjiGlnDYJXWxyOA900iqXmEBj8uaPUPI",
  authDomain:        "iot-weather-system-b3b79.firebaseapp.com",
  databaseURL:       "https://iot-weather-system-b3b79-default-rtdb.firebaseio.com",
  projectId:         "iot-weather-system-b3b79",
  storageBucket:     "iot-weather-system-b3b79.firebasestorage.app",
  messagingSenderId: "777269908658",
  appId:             "1:777269908658:web:fc89d2e8620348b15225ab"
};

// Initialise Firebase app
firebase.initializeApp(firebaseConfig);
const db = firebase.database();


/* ──────────────────────────────────────────────────────────────
   2. STATE & CONSTANTS
   ────────────────────────────────────────────────────────────── */

// Maximum data points kept in memory for the charts
const MAX_POINTS = 30;

// Alert thresholds (°C)
const TEMP_HIGH = 30;
const TEMP_LOW  = 10;

// Rolling history arrays used by charts and AI predictor
let tempHistory = [];  // { value: Number, time: Date }
let humHistory  = [];  // { value: Number, time: Date }

// Session stats
let stats = {
  tempMin: Infinity, tempMax: -Infinity, tempSum: 0,
  humMin:  Infinity, humMax:  -Infinity, humSum:  0,
  count: 0
};

// Whether alert is currently showing
let alertVisible = false;

// Simulation interval handle (used if Firebase is not reachable)
let simInterval = null;


/* ──────────────────────────────────────────────────────────────
   3. CHART INITIALISATION (Chart.js)
   ────────────────────────────────────────────────────────────── */

/** Shared chart defaults — dark theme colours */
Chart.defaults.color       = '#5a7a8a';
Chart.defaults.borderColor = 'rgba(0,200,255,0.08)';
Chart.defaults.font.family = "'IBM Plex Mono', monospace";
Chart.defaults.font.size   = 11;

/**
 * Build Chart.js dataset config for a single line
 * @param {string} label
 * @param {string} color  CSS colour string
 */
function makeLineDataset(label, color) {
  return {
    label,
    data: [],
    borderColor:     color,
    backgroundColor: color.replace(')', ', 0.08)').replace('rgb', 'rgba'),
    borderWidth:     2,
    pointRadius:     3,
    pointHoverRadius:6,
    pointBackgroundColor: color,
    tension: 0.4,
    fill: true
  };
}

// ── Temperature Chart ──
const tempCtx = document.getElementById('tempChart').getContext('2d');
const tempChart = new Chart(tempCtx, {
  type: 'line',
  data: {
    labels:   [],
    datasets: [makeLineDataset('Temperature (°C)', 'rgb(0,200,255)')]
  },
  options: {
    responsive:          true,
    maintainAspectRatio: false,
    animation:           { duration: 400 },
    plugins: {
      legend: { display: false },
      tooltip: {
        backgroundColor: '#0d1117',
        borderColor:     'rgba(0,200,255,0.3)',
        borderWidth:     1,
        titleColor:      '#00c8ff',
        bodyColor:       '#e8f4f8',
        callbacks: {
          label: ctx => ` ${ctx.parsed.y.toFixed(1)} °C`
        }
      }
    },
    scales: {
      x: {
        grid:   { color: 'rgba(0,200,255,0.05)' },
        ticks:  { maxTicksLimit: 6, maxRotation: 0 }
      },
      y: {
        grid:       { color: 'rgba(0,200,255,0.05)' },
        suggestedMin: 0,
        suggestedMax: 50,
        ticks: { callback: v => v + '°' }
      }
    }
  }
});

// ── Humidity Sparkline Chart ──
const humCtx  = document.getElementById('humChart').getContext('2d');
const humChart = new Chart(humCtx, {
  type: 'line',
  data: {
    labels:   [],
    datasets: [makeLineDataset('Humidity (%)', 'rgb(0,229,160)')]
  },
  options: {
    responsive:          true,
    maintainAspectRatio: false,
    animation:           { duration: 400 },
    plugins: {
      legend: { display: false },
      tooltip: {
        backgroundColor: '#0d1117',
        borderColor:     'rgba(0,229,160,0.3)',
        borderWidth:     1,
        titleColor:      '#00e5a0',
        bodyColor:       '#e8f4f8',
        callbacks: {
          label: ctx => ` ${ctx.parsed.y.toFixed(1)} %`
        }
      }
    },
    scales: {
      x: {
        grid:  { color: 'rgba(0,229,160,0.05)' },
        ticks: { maxTicksLimit: 6, maxRotation: 0 }
      },
      y: {
        grid:        { color: 'rgba(0,229,160,0.05)' },
        suggestedMin: 0,
        suggestedMax: 100,
        ticks: { callback: v => v + '%' }
      }
    }
  }
});


/* ──────────────────────────────────────────────────────────────
   4. FIREBASE LISTENER
   Listens to the root path of the Realtime Database.
   Arduino should write data in the format:
     { temperature: 24.5, humidity: 58.2, time: <unix ms> }
   ────────────────────────────────────────────────────────────── */

const dataRef = db.ref('weather_data');

// Listen for each new reading pushed by weather.py
dataRef.limitToLast(1).on('child_added',
  snapshot => {
    const data = snapshot.val();

    // Guard: skip if no data yet
    if (!data || data.temperature === undefined) return;

    const temp = parseFloat(data.temperature);
    const hum  = parseFloat(data.humidity);

    // Parse stored "HH:MM:SS" time string into a full Date
    let ts = new Date();
    if (data.time) {
      const [h, m, s] = data.time.split(':').map(Number);
      ts = new Date(ts.getFullYear(), ts.getMonth(), ts.getDate(), h, m, s);
    }

    // Push readings into history
    recordReading(temp, hum, ts);

    // Mark system as online
    setSystemStatus(true);
    document.getElementById('footerFirebaseStatus').textContent = 'Firebase Connected ✓';

    // Stop simulation if it was running
    if (simInterval) {
      clearInterval(simInterval);
      simInterval = null;
    }
  },
  error => {
    // Firebase error → mark offline and fall back to simulation
    console.warn('Firebase error:', error.message);
    setSystemStatus(false);
    document.getElementById('footerFirebaseStatus').textContent = 'Firebase Offline — Simulation Active';
    startSimulation();
  }
);

// Connection state listener
db.ref('.info/connected').on('value', snap => {
  setSystemStatus(snap.val() === true);
});


/* ──────────────────────────────────────────────────────────────
   5. UI UPDATE FUNCTIONS
   ────────────────────────────────────────────────────────────── */

/**
 * Master update called every time a new reading arrives.
 * @param {number} temp   Temperature in °C
 * @param {number} hum    Humidity in %
 * @param {Date}   time   Timestamp of the reading
 */
function recordReading(temp, hum, time) {
  // Push to history (cap at MAX_POINTS)
  tempHistory.push({ value: temp, time });
  humHistory.push({  value: hum,  time });
  if (tempHistory.length > MAX_POINTS) tempHistory.shift();
  if (humHistory.length  > MAX_POINTS) humHistory.shift();

  // Update all UI sections
  updateKpiCards(temp, hum, time);
  updateCharts();
  updateAlerts(temp);
  updatePrediction();
  updateStats(temp, hum);
}

/**
 * Refresh the three KPI cards at the top.
 */
function updateKpiCards(temp, hum, time) {
  const tempEl = document.getElementById('tempValue');
  const humEl  = document.getElementById('humValue');

  // Animate flash on value change
  flashValue(tempEl);
  flashValue(humEl);

  tempEl.textContent = temp.toFixed(1);
  humEl.textContent  = hum.toFixed(1);

  // Last-updated time
  document.getElementById('lastUpdated').textContent = formatTime(time);

  // Reading counter
  document.getElementById('readingCount').textContent =
    `${stats.count + 1} reading${stats.count === 0 ? '' : 's'} this session`;

  // Trend arrow and status for temperature
  const trend = getTrend(tempHistory);
  const tempTrendEl  = document.getElementById('tempTrend');
  const tempStatusEl = document.getElementById('tempStatus');

  tempTrendEl.textContent = trend.arrow;
  tempTrendEl.style.color = trend.color;
  tempStatusEl.textContent = getStatusLabel(temp);

  // Temperature card colour state
  const tempCard = document.getElementById('tempCard');
  tempCard.classList.remove('danger', 'cold');
  if (temp > TEMP_HIGH) tempCard.classList.add('danger');
  else if (temp < TEMP_LOW) tempCard.classList.add('cold');

  // Humidity trend
  const humTrend = getTrend(humHistory);
  document.getElementById('humTrend').textContent = humTrend.arrow;
  document.getElementById('humTrend').style.color = humTrend.color;
}

/**
 * Push new data points into both Chart.js charts and re-render.
 */
function updateCharts() {
  const tempLabels = tempHistory.map(p => formatTime(p.time));
  const tempData   = tempHistory.map(p => p.value);

  tempChart.data.labels                = tempLabels;
  tempChart.data.datasets[0].data      = tempData;
  tempChart.update('none');  // 'none' skips animation for live feel

  const humLabels = humHistory.map(p => formatTime(p.time));
  const humData   = humHistory.map(p => p.value);

  humChart.data.labels           = humLabels;
  humChart.data.datasets[0].data = humData;
  humChart.update('none');
}

/**
 * Update the session statistics panel.
 */
function updateStats(temp, hum) {
  stats.count++;
  stats.tempMin = Math.min(stats.tempMin, temp);
  stats.tempMax = Math.max(stats.tempMax, temp);
  stats.tempSum += temp;
  stats.humMin  = Math.min(stats.humMin, hum);
  stats.humMax  = Math.max(stats.humMax, hum);
  stats.humSum  += hum;

  const avg = n => (n / stats.count).toFixed(1);

  document.getElementById('tempMin').textContent = stats.tempMin.toFixed(1) + '°C';
  document.getElementById('tempMax').textContent = stats.tempMax.toFixed(1) + '°C';
  document.getElementById('humMin').textContent  = stats.humMin.toFixed(1)  + '%';
  document.getElementById('humMax').textContent  = stats.humMax.toFixed(1)  + '%';
  document.getElementById('tempAvg').textContent = avg(stats.tempSum)       + '°C';
  document.getElementById('humAvg').textContent  = avg(stats.humSum)        + '%';
}


/* ──────────────────────────────────────────────────────────────
   6. ALERT SYSTEM
   Shows/hides the alert banner and colours it based on threshold.
   ────────────────────────────────────────────────────────────── */

function updateAlerts(temp) {
  const banner = document.getElementById('alertBanner');
  const icon   = document.getElementById('alertIcon');
  const text   = document.getElementById('alertText');

  if (temp > TEMP_HIGH) {
    // HIGH temperature alert (red)
    banner.className = 'alert-banner show high-temp';
    icon.textContent = '🔥';
    text.textContent = `High Temperature Detected — Current: ${temp.toFixed(1)}°C (Threshold: ${TEMP_HIGH}°C)`;
    alertVisible = true;

  } else if (temp < TEMP_LOW) {
    // LOW temperature alert (blue)
    banner.className = 'alert-banner show low-temp';
    icon.textContent = '❄';
    text.textContent = `Low Temperature Detected — Current: ${temp.toFixed(1)}°C (Threshold: ${TEMP_LOW}°C)`;
    alertVisible = true;

  } else if (alertVisible) {
    // Temperature returned to normal — dismiss the alert
    dismissAlert();
  }
}

/** Manually dismiss the alert banner */
function dismissAlert() {
  document.getElementById('alertBanner').className = 'alert-banner';
  alertVisible = false;
}


/* ──────────────────────────────────────────────────────────────
   7. AI PREDICTION ENGINE
   ──────────────────────────────────────────────────────────────
   Uses simple Ordinary Least Squares (OLS) linear regression
   on the recent temperature history to predict future values.
   Formula:  y = slope * x + intercept
   x = minutes since first data point in history window
   ────────────────────────────────────────────────────────────── */

function updatePrediction() {
  // Need at least 4 readings for a meaningful regression
  if (tempHistory.length < 4) {
    document.getElementById('predictNote').textContent =
      `Need ${4 - tempHistory.length} more reading(s) to generate predictions…`;
    return;
  }

  // Build (x, y) pairs: x = minutes from first point, y = temperature
  const t0  = tempHistory[0].time.getTime();
  const xy  = tempHistory.map(p => ({
    x: (p.time.getTime() - t0) / 60000,  // minutes
    y: p.value
  }));

  const n    = xy.length;
  const sumX = xy.reduce((a, p) => a + p.x, 0);
  const sumY = xy.reduce((a, p) => a + p.y, 0);
  const sumXY= xy.reduce((a, p) => a + p.x * p.y, 0);
  const sumX2= xy.reduce((a, p) => a + p.x * p.x, 0);

  const denom = n * sumX2 - sumX * sumX;
  if (Math.abs(denom) < 1e-9) return;  // avoid division by zero

  const slope     = (n * sumXY - sumX * sumY) / denom;
  const intercept = (sumY - slope * sumX) / n;

  // Last recorded x (minutes)
  const lastX = xy[xy.length - 1].x;

  // Predict at +10, +20, +30 minutes from NOW
  const predict = mins => intercept + slope * (lastX + mins);
  const p10 = predict(10);
  const p20 = predict(20);
  const p30 = predict(30);

  // Display +15 min as the headline prediction
  const p15 = predict(15);

  // Update UI
  document.getElementById('predictValue').innerHTML =
    `${p15.toFixed(1)}<span>°C</span>`;

  // Trend message based on slope magnitude
  const trendMsg = slope > 0.1
    ? '↑ Increasing trend'
    : slope < -0.1
      ? '↓ Decreasing trend'
      : '→ Stable';

  document.getElementById('predictTrend').textContent = trendMsg;

  // Forecast pills
  document.getElementById('pred10').textContent = p10.toFixed(1) + '°';
  document.getElementById('pred20').textContent = p20.toFixed(1) + '°';
  document.getElementById('pred30').textContent = p30.toFixed(1) + '°';

  // Confidence: inversely proportional to residual error, capped 40–95%
  const residuals = xy.map(p =>
    Math.abs(p.y - (intercept + slope * p.x))
  );
  const rmse = Math.sqrt(residuals.reduce((a, v) => a + v * v, 0) / n);
  const confidence = Math.max(40, Math.min(95, 95 - rmse * 10));

  document.getElementById('confidenceVal').textContent = confidence.toFixed(0) + '%';
  document.getElementById('confidenceBar').style.width = confidence + '%';

  // Explanatory note
  document.getElementById('predictNote').textContent =
    `Linear regression over last ${n} readings · slope: ${slope > 0 ? '+' : ''}${slope.toFixed(2)}°C/min`;
}


/* ──────────────────────────────────────────────────────────────
   8. SYSTEM STATUS INDICATOR
   ────────────────────────────────────────────────────────────── */

function setSystemStatus(online) {
  const dot   = document.getElementById('statusDot');
  const label = document.getElementById('statusLabel');

  if (online) {
    dot.className   = 'status-dot online';
    label.textContent = 'Online';
  } else {
    dot.className   = 'status-dot offline';
    label.textContent = 'Offline';
  }
}


/* ──────────────────────────────────────────────────────────────
   9. CLOCK & UTILITY HELPERS
   ────────────────────────────────────────────────────────────── */

/** Format a Date object to HH:MM:SS */
function formatTime(date) {
  return date.toLocaleTimeString('en-ZA', {
    hour: '2-digit', minute: '2-digit', second: '2-digit', hour12: false
  });
}

/** Live clock tick in the header */
function tickClock() {
  document.getElementById('headerClock').textContent = formatTime(new Date());
}
setInterval(tickClock, 1000);
tickClock();

/**
 * Returns trend direction based on last 5 history points.
 * @returns {{ arrow: string, color: string }}
 */
function getTrend(history) {
  if (history.length < 3) return { arrow: '→', color: '#5a7a8a' };
  const recent = history.slice(-5);
  const first  = recent[0].value;
  const last   = recent[recent.length - 1].value;
  const diff   = last - first;
  if (diff >  0.5) return { arrow: '↑', color: '#ff6b80' };
  if (diff < -0.5) return { arrow: '↓', color: '#4d9fff' };
  return { arrow: '→', color: '#5a7a8a' };
}

/**
 * Returns a human-readable status label for a temperature.
 */
function getStatusLabel(temp) {
  if (temp > TEMP_HIGH) return 'High — Warning';
  if (temp < TEMP_LOW)  return 'Low — Warning';
  if (temp > 25)        return 'Warm';
  if (temp > 18)        return 'Nominal';
  return 'Cool';
}

/**
 * Briefly flash a KPI value element to signal an update.
 */
function flashValue(el) {
  el.classList.remove('flash');
  // Trigger reflow so re-adding the class re-starts the animation
  void el.offsetWidth;
  el.classList.add('flash');
  setTimeout(() => el.classList.remove('flash'), 700);
}


/* ──────────────────────────────────────────────────────────────
   10. SIMULATION MODE
   ──────────────────────────────────────────────────────────────
   Activated automatically when Firebase is unreachable.
   Generates realistic-looking sensor data so you can preview
   the dashboard layout and animations without hardware.
   ────────────────────────────────────────────────────────────── */

let simTemp = 22 + Math.random() * 6;   // starting temperature
let simHum  = 45 + Math.random() * 20;  // starting humidity

/**
 * Generate one simulated reading and push it through the pipeline.
 */
function simulateReading() {
  // Random walk with slight drift
  simTemp += (Math.random() - 0.48) * 0.8;
  simHum  += (Math.random() - 0.5)  * 1.5;

  // Clamp to realistic ranges
  simTemp = Math.max(5, Math.min(40, simTemp));
  simHum  = Math.max(20, Math.min(95, simHum));

  recordReading(simTemp, simHum, new Date());
}

/**
 * Begin simulation loop (3-second interval).
 * Safe to call multiple times — won't double-start.
 */
function startSimulation() {
  if (simInterval) return;
  setSystemStatus(false);
  simInterval = setInterval(simulateReading, 3000);
  simulateReading();  // fire once immediately
}


/* ──────────────────────────────────────────────────────────────
   BOOTSTRAP
   ──────────────────────────────────────────────────────────────
   The Firebase listener starts automatically when db.ref() is
   set up above. If the placeholder config is still in place,
   Firebase will fail and simulation mode will start.
   ────────────────────────────────────────────────────────────── */

// Detect placeholder config and go straight to simulation
if (firebaseConfig.apiKey === 'YOUR_API_KEY') {
  console.info(
    '%c[ArduinoSense] Firebase config not set — running in Simulation Mode',
    'color:#ffa832;font-weight:bold'
  );
  document.getElementById('footerFirebaseStatus').textContent =
    'Demo / Simulation Mode — Add Firebase config to connect';
  setSystemStatus(false);
  document.getElementById('statusLabel').textContent = 'Simulation';
  startSimulation();
}
