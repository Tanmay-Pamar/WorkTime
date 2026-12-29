/* WorkTime — static single-page app backed by Supabase (Auth + Postgres).
 * Pages use hash routes (#/clock, #/jobs …) so the site works on any static host
 * without server rewrites.
 */
(function () {
  "use strict";

  var app = document.getElementById("app");
  var cfg = window.WORKTIME_CONFIG || {};

  // ---------- setup check ----------

  var configured =
    cfg.SUPABASE_URL && cfg.SUPABASE_ANON_KEY && !/YOUR_SUPABASE/.test(cfg.SUPABASE_URL + cfg.SUPABASE_ANON_KEY);
  if (!configured || !window.supabase) {
    app.innerHTML =
      '<main class="auth-wrap" style="max-width:none"><article class="panel setup-card">' +
      '<div class="auth-brand" style="justify-content:flex-start"><span class="brand-mark">W</span><span>WorkTime<small>SETUP NEEDED</small></span></div>' +
      (window.supabase
        ? "<h2>Connect your Supabase database</h2><p class=\"muted-text\">WorkTime needs a Supabase project to store accounts, jobs and shifts.</p>" +
          "<ol><li>Create a free project at <a href=\"https://supabase.com\" target=\"_blank\" rel=\"noopener\">supabase.com</a>.</li>" +
          "<li>Open <b>SQL Editor</b>, paste the contents of <code>supabase/schema.sql</code> and click <b>Run</b>.</li>" +
          "<li>Copy the <b>Project URL</b> and <b>anon public key</b> (Project Settings → API) into <code>js/config.js</code>.</li>" +
          "<li>Upload the files again and reload this page.</li></ol>"
        : "<h2>Couldn't load Supabase</h2><p class=\"muted-text\">The Supabase library didn't load from the CDN. Check your internet connection or any content blockers, then reload.</p>") +
      "</article></main>";
    return;
  }

  var sb = window.supabase.createClient(cfg.SUPABASE_URL, cfg.SUPABASE_ANON_KEY, {
    auth: { persistSession: true, autoRefreshToken: true, detectSessionInUrl: true },
  });

  // ---------- helpers ----------

  var ESC = { "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" };
  function esc(v) { return String(v == null ? "" : v).replace(/[&<>"']/g, function (c) { return ESC[c]; }); }
  function money(n) { return (Number(n) || 0).toFixed(2); }
  function round2(n) { return Math.round(n * 100) / 100; }
  function pad(n) { return String(n).padStart(2, "0"); }

  var LOCAL_RE = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}/;
  var USERNAME_RE = /^[a-z0-9_.-]{3,32}$/;
  var USERNAME_ATTRS = 'minlength="3" maxlength="32" pattern="[A-Za-z0-9_.\\-]{3,32}" title="3–32 characters: letters, numbers, dots, dashes or underscores"';
  var MONTHS = ["January", "February", "March", "April", "May", "June", "July", "August", "September", "October", "November", "December"];
  var DAYS = ["Sunday", "Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday"];

  /** Compare local "YYYY-MM-DDTHH:MM" strings as epochs (treated as UTC so DST doesn't matter). */
  function toEpoch(s) { return Date.parse(s.slice(0, 16) + ":00Z"); }
  /** This device's local time as "YYYY-MM-DDTHH:MM". */
  function stamp(d) {
    d = d || new Date();
    return d.getFullYear() + "-" + pad(d.getMonth() + 1) + "-" + pad(d.getDate()) + "T" + pad(d.getHours()) + ":" + pad(d.getMinutes());
  }
  function shiftHours(s) {
    if (!s.endTime) return 0;
    var seconds = Math.max(0, (toEpoch(s.endTime) - toEpoch(s.startTime)) / 1000 - (s.breakMinutes || 0) * 60);
    return round2(seconds / 3600);
  }
  function shiftPay(s) { return round2(shiftHours(s) * s.hourlyRate); }

  function baseUrl() { return location.origin + location.pathname; }
  function username() {
    if (!user) return "";
    return (user.user_metadata && user.user_metadata.username) || (user.email || "").split("@")[0];
  }

  // ---------- data access ----------

  function q(builder) {
    return builder.then(function (res) {
      if (res.error) throw res.error;
      return res.data;
    });
  }
  function toJob(r) {
    return {
      id: r.id, name: r.name, hourlyRate: r.hourly_rate, color: r.color, active: r.active,
      shiftCount: r.shifts && r.shifts[0] ? r.shifts[0].count : 0,
    };
  }
  function toShift(r) {
    var j = r.jobs || {};
    return {
      id: r.id, jobId: r.job_id, startTime: r.start_time, endTime: r.end_time, breakMinutes: r.break_minutes,
      notes: r.notes || "", jobName: j.name || "", hourlyRate: j.hourly_rate || 0, color: j.color || "#5267d8",
    };
  }
  function loadJobs(onlyActive) {
    var b = sb.from("jobs").select("*, shifts(count)");
    if (onlyActive) b = b.eq("active", true);
    return q(b.order("name")).then(function (rows) { return rows.map(toJob); });
  }
  function loadShifts(filter) {
    var b = sb.from("shifts").select("*, jobs(name, hourly_rate, color)");
    if (filter) b = filter(b);
    return q(b.order("start_time", { ascending: false })).then(function (rows) { return rows.map(toShift); });
  }
  function friendlyError(e) {
    var msg = (e && e.message) || String(e);
    if (e && e.code === "23505") return "Clock out of the active shift before starting another.";
    if (/Failed to fetch|NetworkError/i.test(msg)) return "Couldn't reach the database. Check your connection and try again.";
    return msg;
  }

  // ---------- state, flash, routing ----------

  var user = null;
  var flash = null;
  var timerId = null;
  var chart = null;
  var renderSeq = 0;

  function setFlash(type, msg) { flash = [type, msg]; }
  function takeFlash() {
    var f = flash;
    flash = null;
    return f ? '<div class="flash ' + esc(f[0]) + '">' + esc(f[1]) + "</div>" : "";
  }
  function go(hash, f) {
    if (f) setFlash(f[0], f[1]);
    if (location.hash === hash) render();
    else location.hash = hash;
  }
  function parseRoute() {
    var h = location.hash.replace(/^#/, "") || "/";
    var i = h.indexOf("?");
    var path = (i >= 0 ? h.slice(0, i) : h).replace(/\/+$/, "") || "/";
    return { path: path, params: new URLSearchParams(i >= 0 ? h.slice(i + 1) : "") };
  }
  function cleanup() {
    if (timerId) clearInterval(timerId);
    timerId = null;
    if (chart) chart.destroy();
    chart = null;
  }

  // ---------- layouts ----------

  function authLayout(title, intro, inner) {
    document.title = title + " | WorkTime";
    document.body.className = "auth-body";
    return (
      '<main class="auth-wrap"><div class="auth-brand"><span class="brand-mark">W</span><span>WorkTime<small>PERSONAL TRACKER</small></span></div>' +
      '<article class="panel auth-card"><h2>' + esc(title) + '</h2><p class="muted-text">' + intro + "</p>" + takeFlash() + inner + "</article></main>"
    );
  }

  function shell(view) {
    document.title = view.title + " | WorkTime";
    document.body.className = "";
    var a = function (n) { return view.nav === n ? "active" : ""; };
    var name = username();
    return (
      '<div class="app-shell"><aside class="sidebar">' +
      '<a class="brand" href="#/"><span class="brand-mark">W</span><span>WorkTime<small>PERSONAL TRACKER</small></span></a><nav>' +
      '<a href="#/" class="' + a("dashboard") + '">▦ <span>Dashboard</span></a>' +
      '<a href="#/clock" class="' + a("clock") + '">◷ <span>Clock In / Out</span></a>' +
      '<a href="#/jobs" class="' + a("jobs") + '">▤ <span>My Jobs</span></a>' +
      '<a href="#/timesheets" class="' + a("timesheets") + '">▧ <span>Timesheets</span></a>' +
      '<a href="#/reports" class="' + a("reports") + '">▥ <span>Reports</span></a>' +
      '<a href="#/profile" class="' + a("profile") + '">◉ <span>Profile</span></a></nav>' +
      '<div class="sidebar-bottom"><a class="avatar" href="#/profile" title="Profile">' + esc(name.slice(0, 2).toUpperCase()) + "</a>" +
      '<div class="account-info"><strong>' + esc(name) + '</strong><small><a href="#/profile">View profile</a></small></div>' +
      '<button class="text-button logout-button" type="button" data-click="logout" title="Log out">Log out</button></div></aside>' +
      '<main class="main"><header class="topbar"><div><span class="eyebrow">WORK HOURS MANAGEMENT</span><h1>' + esc(view.heading || view.title) + "</h1></div>" +
      '<a class="button primary" href="#/shift/new">＋ Add shift</a></header>' +
      '<section class="content">' + takeFlash() + view.body + "</section>" +
      "<footer>WorkTime · CAD currency · Gross earnings estimates</footer></main></div>"
    );
  }

  function jobOptions(list, selected) {
    return list.map(function (j) {
      return '<option value="' + j.id + '" ' + (String(selected) === String(j.id) ? "selected" : "") + ">" + esc(j.name) + " — $" + money(j.hourlyRate) + "/hr</option>";
    }).join("");
  }

  // ---------- auth pages ----------

  function loginView() {
    return {
      html: authLayout("Welcome back", "Log in to see your jobs, shifts and earnings.",
        '<form data-form="login" class="form-stack">' +
        '<label>Email<input type="email" name="email" autocomplete="email" required autofocus></label>' +
        '<label>Password<input type="password" name="password" autocomplete="current-password" required></label>' +
        '<div class="auth-links"><span></span><a href="#/forgot">Forgot password?</a></div>' +
        '<button class="button primary" type="submit">Log in</button></form>' +
        '<p class="auth-switch">New here? <a href="#/signup">Create an account →</a></p>'),
    };
  }
  function signupView() {
    return {
      html: authLayout("Create your account", "Sign up to start tracking your own work hours. Your data is private to your account.",
        '<form data-form="signup" class="form-stack">' +
        '<label>Username<input name="username" autocomplete="nickname" required ' + USERNAME_ATTRS + " autofocus></label>" +
        '<label>Email<input type="email" name="email" autocomplete="email" required></label>' +
        '<label>Password<input type="password" name="password" autocomplete="new-password" required minlength="8" maxlength="200"></label>' +
        '<label>Confirm password<input type="password" name="confirm" autocomplete="new-password" required minlength="8" maxlength="200"></label>' +
        '<button class="button primary" type="submit">Create account</button></form>' +
        '<p class="auth-switch">Already have an account? <a href="#/login">Log in →</a></p>'),
    };
  }
  function forgotView() {
    return {
      html: authLayout("Reset your password", "Enter your account email and we'll send you a link to choose a new password.",
        '<form data-form="forgot" class="form-stack">' +
        '<label>Email<input type="email" name="email" autocomplete="email" required autofocus></label>' +
        '<button class="button primary" type="submit">Send reset link</button></form>' +
        '<p class="auth-switch"><a href="#/login">← Back to log in</a></p>'),
    };
  }
  function resetView() {
    return {
      html: authLayout("Choose a new password", "Enter a new password for " + esc(user.email) + ".",
        '<form data-form="reset" class="form-stack">' +
        '<input type="email" name="email" value="' + esc(user.email) + '" autocomplete="username" hidden>' +
        '<label>New password <small>(at least 8 characters)</small><input type="password" name="password" autocomplete="new-password" required minlength="8" maxlength="200" autofocus></label>' +
        '<label>Confirm new password<input type="password" name="confirm" autocomplete="new-password" required minlength="8" maxlength="200"></label>' +
        '<button class="button primary" type="submit">Save new password</button></form>'),
    };
  }

  // ---------- app pages ----------

  function dashboardView() {
    return Promise.all([loadJobs(true), loadShifts()]).then(function (r) {
      var activeJobs = r[0], all = r[1];
      var now = new Date();
      var monthStart = now.getFullYear() + "-" + pad(now.getMonth() + 1) + "-01T00:00";
      var dow = (now.getDay() + 6) % 7; // Monday = 0
      var weekStart = stamp(new Date(now.getFullYear(), now.getMonth(), now.getDate() - dow));
      var openShift = all.find(function (s) { return !s.endTime; });

      var monthHours = 0, weekHours = 0, monthPay = 0, totals = {}, recent = [];
      all.forEach(function (s) {
        var h = shiftHours(s), p = shiftPay(s);
        if (s.startTime >= monthStart && s.endTime) {
          monthHours += h; monthPay += p;
          totals[s.jobName] = (totals[s.jobName] || 0) + p;
        }
        if (s.startTime >= weekStart && s.endTime) weekHours += h;
        if (recent.length < 8) recent.push(Object.assign({}, s, { hours: h, pay: p }));
      });
      var labels = Object.keys(totals);
      var values = labels.map(function (k) { return round2(totals[k]); });
      var dateLabel = DAYS[now.getDay()] + ", " + MONTHS[now.getMonth()] + " " + pad(now.getDate()) + ", " + now.getFullYear();

      var body =
        '<div class="welcome-row"><div><h2>Your work at a glance</h2><p>Track shifts across all your jobs in one place.</p></div><div class="date-chip">' + dateLabel + "</div></div>" +
        (openShift ? '<div class="active-banner"><div><span class="live-dot"></span><strong>Currently clocked in at ' + esc(openShift.jobName) + "</strong><p>Started " + esc(openShift.startTime.replace("T", " ")) + '</p></div><a class="button light" href="#/clock">View active shift</a></div>' : "") +
        '<div class="stats-grid">' +
        '<article class="stat-card"><div class="stat-label">Earnings this month</div><div class="stat-value">$' + money(monthPay) + '</div><div class="stat-foot">Gross pay estimate · CAD</div><div class="stat-icon green">$</div></article>' +
        '<article class="stat-card"><div class="stat-label">Hours this month</div><div class="stat-value">' + money(monthHours) + ' <small>hrs</small></div><div class="stat-foot">Completed shifts</div><div class="stat-icon blue">◷</div></article>' +
        '<article class="stat-card"><div class="stat-label">Hours this week</div><div class="stat-value">' + money(weekHours) + ' <small>hrs</small></div><div class="stat-foot">Since Monday</div><div class="stat-icon purple">▦</div></article>' +
        '<article class="stat-card"><div class="stat-label">Active jobs</div><div class="stat-value">' + activeJobs.length + '</div><div class="stat-foot">Employers being tracked</div><div class="stat-icon orange">▤</div></article></div>' +
        '<div class="two-col"><article class="panel"><div class="panel-head"><div><h3>Earnings by job</h3><p>Current month · CAD</p></div><a href="#/reports">View report →</a></div>' +
        (labels.length ? '<div class="chart-wrap"><canvas id="earningsChart"></canvas></div>' : '<div class="empty-state"><div class="empty-icon">▥</div><strong>No earnings recorded yet</strong><p>Add jobs and completed shifts to see your breakdown.</p></div>') +
        '</article><article class="panel"><div class="panel-head"><div><h3>Quick actions</h3><p>Manage your working time</p></div></div>' +
        '<a class="action-link" href="#/clock"><span class="action-icon">◷</span><span><strong>Clock in / out</strong><small>Start or finish a shift</small></span><b>→</b></a>' +
        '<a class="action-link" href="#/jobs"><span class="action-icon">▤</span><span><strong>Add a job</strong><small>Set employer and hourly rate</small></span><b>→</b></a>' +
        '<a class="action-link" href="#/shift/new"><span class="action-icon">＋</span><span><strong>Enter past hours</strong><small>Manually record a shift</small></span><b>→</b></a></article></div>' +
        '<article class="panel"><div class="panel-head"><div><h3>Recent shifts</h3><p>Your latest recorded work sessions</p></div><a href="#/timesheets">All timesheets →</a></div>' +
        (recent.length
          ? '<div class="table-scroll"><table><thead><tr><th>JOB</th><th>DATE</th><th>TIME</th><th>HOURS</th><th>GROSS PAY</th><th>STATUS</th></tr></thead><tbody>' +
            recent.map(function (s) {
              return '<tr><td><span class="job-dot" style="background:' + esc(s.color) + '"></span><strong>' + esc(s.jobName) + "</strong></td><td>" + esc(s.startTime.slice(0, 10)) + "</td><td>" + esc(s.startTime.slice(11, 16)) + " – " + (s.endTime ? esc(s.endTime.slice(11, 16)) : "—") + "</td><td>" + (s.endTime ? money(s.hours) : "—") + "</td><td>" + (s.endTime ? "$" + money(s.pay) : "—") + '</td><td><span class="status ' + (s.endTime ? "done" : "open") + '">' + (s.endTime ? "Completed" : "Active") + "</span></td></tr>";
            }).join("") + "</tbody></table></div>"
          : '<div class="empty-state compact"><strong>No shifts yet</strong><p>Your recorded shifts will appear here.</p></div>') +
        "</article>";

      return {
        title: "Dashboard", nav: "dashboard", body: body,
        after: function () {
          var el = document.getElementById("earningsChart");
          if (!el || !window.Chart) return;
          chart = new window.Chart(el, {
            type: "doughnut",
            data: { labels: labels, datasets: [{ data: values, backgroundColor: ["#5267d8", "#16a477", "#e8a23a", "#8b72d9", "#e27676"], borderWidth: 0, hoverOffset: 5 }] },
            options: { responsive: true, maintainAspectRatio: false, cutout: "70%", plugins: { legend: { position: "bottom", labels: { usePointStyle: true, boxWidth: 7, padding: 18 } } } },
          });
        },
      };
    });
  }

  function jobsView() {
    return loadJobs(false).then(function (list) {
      list.sort(function (a, b) { return Number(b.active) - Number(a.active) || a.name.localeCompare(b.name); });
      var body =
        '<div class="welcome-row"><div><h2>Manage your employers</h2><p>Each job can have its own hourly pay rate.</p></div></div>' +
        '<div class="two-col jobs-layout"><article class="panel"><div class="panel-head"><div><h3>Add a job</h3><p>Enter the employer and your base hourly rate.</p></div></div>' +
        '<form data-form="addJob" class="form-stack"><label>Employer / job name<input name="name" placeholder="e.g. Retail job" required maxlength="80"></label>' +
        '<label>Hourly rate (CAD)<div class="input-prefix"><span>$</span><input name="hourly_rate" type="number" min="0" step="0.01" placeholder="18.00" required></div></label>' +
        '<label>Label colour<input type="color" name="color" value="#5267d8" class="color-input"></label><button class="button primary" type="submit">＋ Save job</button></form></article>' +
        '<article class="panel"><div class="panel-head"><div><h3>Your jobs</h3><p>' + list.length + " job records</p></div></div>" +
        (list.length
          ? '<div class="job-list">' + list.map(function (j) {
              return '<div class="job-row"><span class="job-color" style="background:' + esc(j.color) + '"></span><div class="job-info"><strong>' + esc(j.name) + "</strong><small>$" + money(j.hourlyRate) + "/hour · " + j.shiftCount + ' shifts</small></div><span class="status ' + (j.active ? "done" : "muted") + '">' + (j.active ? "Active" : "Archived") + '</span><div class="inline-actions">' +
                '<button class="text-button" type="button" data-click="toggleJob" data-id="' + j.id + '" data-active="' + j.active + '">' + (j.active ? "Archive" : "Activate") + "</button>" +
                '<button class="text-button danger" type="button" data-click="deleteJob" data-id="' + j.id + '">Delete</button></div></div>';
            }).join("") + "</div>"
          : '<div class="empty-state compact"><strong>No jobs added</strong><p>Add your first employer using the form.</p></div>') +
        "</article></div>";
      return { title: "My Jobs", nav: "jobs", body: body };
    });
  }

  function clockView() {
    return Promise.all([loadShifts(function (b) { return b.is("end_time", null).limit(1); }), loadJobs(true)]).then(function (r) {
      var active = r[0][0], activeJobs = r[1];
      var inner = active
        ? '<span class="live-pill"><i></i> SHIFT IN PROGRESS</span><h2>' + esc(active.jobName) + '</h2><div class="timer" id="timer" data-start="' + esc(active.startTime) + '">00:00:00</div><p class="muted-text">Clocked in at ' + esc(active.startTime.replace("T", " ")) + "</p>" +
          '<form data-form="clockOut" class="clock-out-form"><input type="hidden" name="shift_id" value="' + active.id + '"><label>Unpaid break (minutes)<input type="number" name="break_minutes" min="0" value="0"></label><button class="button danger-button" type="submit">■ Clock out</button></form>'
        : '<div class="clock-symbol">◷</div><h2>Ready to start?</h2><p class="muted-text">Choose which job you are working at.</p>' +
          (activeJobs.length
            ? '<form data-form="clockIn" class="clock-in-form"><label>Select job<select name="job_id" required><option value="">Choose a job...</option>' + jobOptions(activeJobs) + '</select></label><button class="button success-button" type="submit">▶ Clock in</button></form>'
            : '<div class="notice">Add a job before clocking in. <a href="#/jobs">Go to My Jobs →</a></div>');
      var body =
        '<div class="welcome-row"><div><h2>Time clock</h2><p>Only one active shift can run at a time.</p></div></div><div class="clock-card">' + inner + "</div>" +
        '<div class="notice subtle">Clock-in and clock-out times use your device\'s local time. Verify entries before relying on them for payroll.</div>';
      return {
        title: "Clock In / Out", nav: "clock", body: body,
        after: function () {
          var t = document.getElementById("timer");
          if (!t) return;
          var start = new Date(t.dataset.start).getTime();
          var tick = function () {
            var sec = Math.max(0, Math.floor((Date.now() - start) / 1000));
            t.textContent = pad(Math.floor(sec / 3600)) + ":" + pad(Math.floor((sec % 3600) / 60)) + ":" + pad(sec % 60);
          };
          tick();
          timerId = setInterval(tick, 1000);
        },
      };
    });
  }

  function timesheetsView(params) {
    var start = params.get("start") || "", end = params.get("end") || "", jobId = params.get("job_id") || "";
    var filter = function (b) {
      if (/^\d{4}-\d{2}-\d{2}$/.test(start)) b = b.gte("start_time", start);
      if (/^\d{4}-\d{2}-\d{2}$/.test(end)) b = b.lte("start_time", end + "T99");
      if (parseInt(jobId, 10)) b = b.eq("job_id", parseInt(jobId, 10));
      return b;
    };
    return Promise.all([loadShifts(filter), loadJobs(false)]).then(function (r) {
      var totalHours = 0, totalPay = 0;
      var entries = r[0].map(function (s) {
        var hours = shiftHours(s), pay = shiftPay(s);
        totalHours += hours; totalPay += pay;
        return Object.assign({}, s, { hours: hours, pay: pay });
      });
      var body =
        '<div class="welcome-row"><div><h2>Shift history</h2><p>Review, filter, and correct your recorded hours.</p></div><a class="button primary" href="#/shift/new">＋ Add shift</a></div><article class="panel">' +
        '<form data-form="filter" class="filters"><label>From<input type="date" name="start" value="' + esc(start) + '"></label><label>To<input type="date" name="end" value="' + esc(end) + '"></label><label>Job<select name="job_id"><option value="">All jobs</option>' +
        r[1].map(function (j) { return '<option value="' + j.id + '" ' + (jobId === String(j.id) ? "selected" : "") + ">" + esc(j.name) + "</option>"; }).join("") +
        '</select></label><button class="button secondary" type="submit">Filter</button><a class="text-button" href="#/timesheets">Clear</a></form>' +
        '<div class="summary-strip"><div><small>Filtered hours</small><strong>' + money(totalHours) + ' hrs</strong></div><div><small>Gross pay</small><strong>$' + money(totalPay) + '</strong></div><button class="button secondary" type="button" data-click="exportCsv">↓ Export all CSV</button></div>' +
        '<div class="table-scroll"><table><thead><tr><th>JOB</th><th>DATE</th><th>START</th><th>END</th><th>BREAK</th><th>HOURS</th><th>RATE</th><th>GROSS PAY</th><th></th></tr></thead><tbody>' +
        (entries.length
          ? entries.map(function (e) {
              return '<tr><td><span class="job-dot" style="background:' + esc(e.color) + '"></span><strong>' + esc(e.jobName) + "</strong></td><td>" + esc(e.startTime.slice(0, 10)) + "</td><td>" + esc(e.startTime.slice(11, 16)) + "</td><td>" + (e.endTime ? esc(e.endTime.slice(11, 16)) : "Open") + "</td><td>" + e.breakMinutes + "m</td><td>" + money(e.hours) + "</td><td>$" + money(e.hourlyRate) + "</td><td><strong>$" + money(e.pay) + "</strong></td>" +
                '<td><div class="inline-actions"><a class="text-button" href="#/shift/' + e.id + '/edit">Edit</a><button class="text-button danger" type="button" data-click="deleteShift" data-id="' + e.id + '">Delete</button></div></td></tr>';
            }).join("")
          : '<tr><td colspan="9" class="empty-cell">No shifts match these filters.</td></tr>') +
        "</tbody></table></div></article>";
      return { title: "Timesheets", nav: "timesheets", body: body };
    });
  }

  function shiftFormView(id) {
    var loadShift = id
      ? q(sb.from("shifts").select("*").eq("id", id).maybeSingle())
      : Promise.resolve(null);
    return Promise.all([loadShift, loadJobs(!id)]).then(function (r) {
      var shift = r[0], list = r[1];
      if (id && !shift) { go("#/timesheets", ["error", "That shift couldn't be found."]); return null; }
      var body =
        '<div class="form-page"><article class="panel"><div class="panel-head"><div><h3>' + (shift ? "Update shift details" : "Manual shift entry") + "</h3><p>Enter the date and time from your work record.</p></div></div>" +
        (list.length ? "" : '<div class="notice" style="margin:0 0 15px">Add a job before recording shifts. <a href="#/jobs">Go to My Jobs →</a></div>') +
        '<form data-form="saveShift" class="form-stack"><input type="hidden" name="id" value="' + (shift ? shift.id : "") + '">' +
        '<label>Job<select name="job_id" required>' + jobOptions(list, shift && shift.job_id) + "</select></label>" +
        '<label>Clock-in date and time<input type="datetime-local" name="start_time" value="' + (shift ? esc(shift.start_time.slice(0, 16)) : "") + '" required></label>' +
        '<label>Clock-out date and time <small>(leave empty for an open shift)</small><input type="datetime-local" name="end_time" value="' + (shift && shift.end_time ? esc(shift.end_time.slice(0, 16)) : "") + '"></label>' +
        '<label>Unpaid break (minutes)<input type="number" name="break_minutes" min="0" value="' + (shift ? shift.break_minutes : 0) + '"></label>' +
        '<label>Notes<textarea name="notes" rows="3" placeholder="Optional notes">' + (shift ? esc(shift.notes) : "") + "</textarea></label>" +
        '<div class="form-actions"><a class="button secondary" href="#/timesheets">Cancel</a><button class="button primary" type="submit">Save shift</button></div></form></article></div>';
      return { title: shift ? "Edit shift" : "Add shift", nav: "timesheets", body: body };
    });
  }

  function reportsView() {
    return Promise.all([loadJobs(false), loadShifts(function (b) { return b.not("end_time", "is", null); })]).then(function (r) {
      var report = r[0].map(function (j) {
        var js = r[1].filter(function (s) { return s.jobId === j.id; });
        var hours = round2(js.reduce(function (a, s) { return a + shiftHours(s); }, 0));
        return { name: j.name, rate: j.hourlyRate, shifts: js.length, hours: hours, pay: round2(hours * j.hourlyRate) };
      });
      var totalHours = report.reduce(function (a, x) { return a + x.hours; }, 0);
      var totalPay = report.reduce(function (a, x) { return a + x.pay; }, 0);
      var body =
        '<div class="welcome-row"><div><h2>All-time job summary</h2><p>Completed shifts grouped by employer.</p></div><button class="button secondary" type="button" data-click="exportCsv">↓ Export CSV</button></div>' +
        '<div class="stats-grid two-stats"><article class="stat-card"><div class="stat-label">Total recorded hours</div><div class="stat-value">' + money(totalHours) + ' <small>hrs</small></div><div class="stat-foot">Completed shifts only</div></article><article class="stat-card"><div class="stat-label">Total gross earnings</div><div class="stat-value">$' + money(totalPay) + '</div><div class="stat-foot">Before taxes and deductions · CAD</div></article></div>' +
        '<article class="panel"><div class="panel-head"><div><h3>Breakdown by job</h3><p>Based on each job\'s current hourly rate.</p></div></div><div class="table-scroll"><table><thead><tr><th>JOB</th><th>HOURLY RATE</th><th>SHIFTS</th><th>TOTAL HOURS</th><th>GROSS PAY</th></tr></thead><tbody>' +
        (report.length
          ? report.map(function (x) { return "<tr><td><strong>" + esc(x.name) + "</strong></td><td>$" + money(x.rate) + "</td><td>" + x.shifts + "</td><td>" + money(x.hours) + "</td><td><strong>$" + money(x.pay) + "</strong></td></tr>"; }).join("")
          : '<tr><td colspan="5" class="empty-cell">Add jobs and shifts to generate reports.</td></tr>') +
        "</tbody></table></div></article>" +
        '<div class="notice subtle">Historical earnings are recalculated using each job\'s current hourly rate. If your pay rate changes, the old shifts will also reflect the new rate in reports. For accurate historical payroll, avoid changing a job\'s rate after recording shifts.</div>';
      return { title: "Reports", nav: "reports", body: body };
    });
  }

  function profileView() {
    return loadJobs(false).then(function (list) {
      var shiftCount = list.reduce(function (a, j) { return a + j.shiftCount; }, 0);
      var created = new Date(user.created_at);
      var since = MONTHS[created.getMonth()] + " " + created.getDate() + ", " + created.getFullYear();
      var name = username();
      var pendingEmail = user.new_email ? '<p class="muted-text" style="margin:6px 0 0">Waiting for confirmation of ' + esc(user.new_email) + "</p>" : "";
      var body =
        '<div class="welcome-row"><div><h2>Your profile</h2><p>Update your account details and security settings.</p></div></div>' +
        '<article class="panel profile-card"><div class="profile-avatar">' + esc(name.slice(0, 2).toUpperCase()) + '</div><div class="profile-meta"><h3>' + esc(name) + "</h3><p>" + esc(user.email) + " · Member since " + since + "</p>" + pendingEmail + "</div>" +
        '<div class="profile-stats"><div><strong>' + list.length + "</strong><small>Jobs</small></div><div><strong>" + shiftCount + "</strong><small>Shifts</small></div></div></article>" +
        '<div class="two-col profile-grid">' +
        '<article class="panel"><div class="panel-head"><div><h3>Change username</h3><p>The name shown in the app.</p></div></div><form data-form="profileName" class="form-stack">' +
        '<label>New username<input name="username" value="' + esc(name) + '" autocomplete="nickname" required ' + USERNAME_ATTRS + "></label>" +
        '<div class="form-actions"><button class="button primary" type="submit">Save username</button></div></form>' +
        '<div class="panel-head" style="margin-top:24px"><div><h3>Change email</h3><p>This is the address you log in with. A confirmation link is sent to the new address.</p></div></div><form data-form="profileEmail" class="form-stack">' +
        '<label>New email<input type="email" name="email" value="' + esc(user.email) + '" autocomplete="email" required></label>' +
        '<label>Current password<input type="password" name="current_password" autocomplete="current-password" required></label>' +
        '<div class="form-actions"><button class="button primary" type="submit">Change email</button></div></form></article>' +
        '<article class="panel"><div class="panel-head"><div><h3>Change password</h3><p>Other devices are signed out when you change it.</p></div></div><form data-form="profilePassword" class="form-stack">' +
        '<input type="email" name="email" value="' + esc(user.email) + '" autocomplete="username" hidden>' +
        '<label>Current password<input type="password" name="current_password" autocomplete="current-password" required></label>' +
        '<label>New password <small>(at least 8 characters)</small><input type="password" name="password" autocomplete="new-password" required minlength="8" maxlength="200"></label>' +
        '<label>Confirm new password<input type="password" name="confirm" autocomplete="new-password" required minlength="8" maxlength="200"></label>' +
        '<div class="form-actions"><button class="button primary" type="submit">Update password</button></div></form></article></div>' +
        '<article class="panel"><div class="panel-head"><div><h3>Sessions</h3><p>Signed in somewhere you no longer use? Sign out everywhere except this browser.</p></div>' +
        '<button class="button secondary" type="button" data-click="signOutOthers">Sign out other devices</button></div></article>' +
        '<article class="panel danger-zone"><div class="panel-head"><div><h3>Delete account</h3><p>Permanently removes your account and all of its jobs and shifts. This can\'t be undone.</p></div></div>' +
        '<form data-form="deleteAccount" class="form-stack delete-form"><label>Type your username to confirm<input name="confirm_username" autocomplete="off" required placeholder="' + esc(name) + '"></label>' +
        '<label>Current password<input type="password" name="current_password" autocomplete="current-password" required></label>' +
        '<div class="form-actions"><button class="button danger-button" type="submit">Delete my account</button></div></form></article>';
      return { title: "Profile", nav: "profile", body: body };
    });
  }

  function notFoundView() {
    return Promise.resolve({
      title: "Not found", nav: "",
      body: '<div class="empty-state"><div class="empty-icon">?</div><strong>Page not found</strong><p>That page doesn\'t exist. <a href="#/">Back to the dashboard →</a></p></div>',
    });
  }

  function routeView(path, params) {
    var m;
    if (path === "/") return dashboardView();
    if (path === "/clock") return clockView();
    if (path === "/jobs") return jobsView();
    if (path === "/timesheets") return timesheetsView(params);
    if (path === "/shift/new") return shiftFormView(null);
    if ((m = path.match(/^\/shift\/(\d+)\/edit$/))) return shiftFormView(Number(m[1]));
    if (path === "/reports") return reportsView();
    if (path === "/profile") return profileView();
    return notFoundView();
  }

  // ---------- render ----------

  function render() {
    var seq = ++renderSeq;
    cleanup();
    var route = parseRoute();
    var path = route.path;

    if (path === "/reset") {
      if (!user) return go("#/login", ["error", "That password reset link is invalid or has expired. Request a new one."]);
      app.innerHTML = resetView().html;
      return;
    }
    var publicViews = { "/login": loginView, "/signup": signupView, "/forgot": forgotView };
    if (publicViews[path]) {
      if (user) return go("#/");
      app.innerHTML = publicViews[path]().html;
      return;
    }
    if (!user) return go("#/login");

    routeView(path, route.params)
      .then(function (view) {
        if (!view || seq !== renderSeq) return;
        app.innerHTML = shell(view);
        if (view.after) view.after();
        window.scrollTo(0, 0);
      })
      .catch(function (e) {
        if (seq !== renderSeq) return;
        setFlash("error", "Couldn't load this page: " + friendlyError(e));
        app.innerHTML = shell({ title: "Something went wrong", nav: "", body: '<p class="muted-text">Make sure you ran <b>supabase/schema.sql</b> in your Supabase SQL Editor, then <a href="javascript:location.reload()">reload</a>.</p>' });
      });
  }

  // ---------- actions ----------

  /** Re-check the current password by signing in again as the same user (a failed attempt leaves the session untouched). */
  function checkPassword(pw) {
    return sb.auth.signInWithPassword({ email: user.email, password: pw }).then(function (res) { return !res.error; });
  }
  function authCall(promise) {
    return promise.then(function (res) {
      if (res.error) throw res.error;
      return res.data;
    });
  }
  function csvCell(v) {
    var s = String(v == null ? "" : v);
    return /[",\r\n]/.test(s) ? '"' + s.replace(/"/g, '""') + '"' : s;
  }

  var forms = {
    login: function (get) {
      return sb.auth.signInWithPassword({ email: get("email").trim(), password: get("password") }).then(function (res) {
        if (res.error) {
          var msg = /confirm/i.test(res.error.message) ? "Please confirm your email address first — check your inbox for the link." : "Incorrect email or password.";
          return go("#/login", ["error", msg]);
        }
        user = res.data.user;
        go("#/");
      });
    },
    signup: function (get) {
      var name = get("username").trim().toLowerCase(), pw = get("password");
      if (!USERNAME_RE.test(name)) return go("#/signup", ["error", "Username must be 3–32 characters: letters, numbers, dots, dashes or underscores."]);
      if (pw.length < 8 || pw.length > 200) return go("#/signup", ["error", "Password must be at least 8 characters."]);
      if (pw !== get("confirm")) return go("#/signup", ["error", "The two passwords don't match."]);
      return sb.auth.signUp({ email: get("email").trim(), password: pw, options: { data: { username: name }, emailRedirectTo: baseUrl() } }).then(function (res) {
        if (res.error) return go("#/signup", ["error", res.error.message]);
        if (res.data.session) { user = res.data.user; return go("#/", ["success", "Welcome to WorkTime! Start by adding a job."]); }
        go("#/login", ["success", "Account created. Check your inbox for a confirmation link, then log in."]);
      });
    },
    forgot: function (get) {
      return sb.auth.resetPasswordForEmail(get("email").trim(), { redirectTo: baseUrl() + "?recovery=1" }).then(function (res) {
        if (res.error) return go("#/forgot", ["error", res.error.message]);
        go("#/login", ["success", "If an account exists for that email, a password reset link is on its way."]);
      });
    },
    reset: function (get) {
      var pw = get("password");
      if (pw.length < 8) return go("#/reset", ["error", "Password must be at least 8 characters."]);
      if (pw !== get("confirm")) return go("#/reset", ["error", "The two passwords don't match."]);
      return authCall(sb.auth.updateUser({ password: pw })).then(function () {
        go("#/", ["success", "Your password has been changed."]);
      });
    },
    addJob: function (get) {
      var name = get("name").trim().slice(0, 80), rate = parseFloat(get("hourly_rate"));
      if (!name || !isFinite(rate) || rate < 0) return go("#/jobs", ["error", "Enter a job name and a valid non-negative hourly rate."]);
      var color = /^#[0-9a-fA-F]{6}$/.test(get("color")) ? get("color") : "#5267d8";
      return q(sb.from("jobs").insert({ name: name, hourly_rate: rate, color: color })).then(function () { go("#/jobs", ["success", "Job added."]); });
    },
    clockIn: function (get) {
      var jobId = parseInt(get("job_id"), 10);
      if (!jobId) return go("#/clock", ["error", "Choose a job first."]);
      return q(sb.from("shifts").insert({ job_id: jobId, start_time: stamp() })).then(function () { go("#/clock", ["success", "Clocked in."]); });
    },
    clockOut: function (get) {
      var breakMinutes = Math.max(0, parseInt(get("break_minutes"), 10) || 0);
      return q(sb.from("shifts").update({ end_time: stamp(), break_minutes: breakMinutes }).eq("id", parseInt(get("shift_id"), 10)).is("end_time", null)).then(function () {
        go("#/clock", ["success", "Clocked out. Shift saved."]);
      });
    },
    saveShift: function (get) {
      var id = parseInt(get("id"), 10) || null;
      var back = id ? "#/shift/" + id + "/edit" : "#/shift/new";
      var jobId = parseInt(get("job_id"), 10), startRaw = get("start_time"), endRaw = get("end_time");
      var breaks = get("break_minutes") === "" ? 0 : Number(get("break_minutes"));
      var startTime = startRaw.slice(0, 16), endTime = endRaw ? endRaw.slice(0, 16) : null;
      var ok = jobId && LOCAL_RE.test(startRaw) && (!endRaw || LOCAL_RE.test(endRaw)) && Number.isInteger(breaks) && breaks >= 0 &&
        !isNaN(toEpoch(startTime)) && (!endTime || (!isNaN(toEpoch(endTime)) && toEpoch(endTime) > toEpoch(startTime)));
      if (!ok) return go(back, ["error", "Check the job, date/time values, and break duration. Clock-out must be after clock-in."]);
      var data = { job_id: jobId, start_time: startTime, end_time: endTime, break_minutes: breaks, notes: get("notes").trim() };
      var req = id ? sb.from("shifts").update(data).eq("id", id) : sb.from("shifts").insert(data);
      return q(req).then(function () { go("#/timesheets", ["success", id ? "Shift updated." : "Shift entry saved."]); }, function (e) {
        go(back, ["error", e.code === "23505" ? "You already have an open shift. Give this shift a clock-out time, or clock out of the active one first." : friendlyError(e)]);
      });
    },
    filter: function (get) {
      var p = new URLSearchParams();
      ["start", "end", "job_id"].forEach(function (k) { if (get(k)) p.set(k, get(k)); });
      var s = p.toString();
      go("#/timesheets" + (s ? "?" + s : ""));
    },
    profileName: function (get) {
      var name = get("username").trim().toLowerCase();
      if (!USERNAME_RE.test(name)) return go("#/profile", ["error", "Username must be 3–32 characters: letters, numbers, dots, dashes or underscores."]);
      if (name === username()) return go("#/profile", ["success", "Username unchanged."]);
      return authCall(sb.auth.updateUser({ data: { username: name } })).then(function (d) {
        user = d.user;
        go("#/profile", ["success", "Username changed to " + name + "."]);
      });
    },
    profileEmail: function (get) {
      var email = get("email").trim();
      if (email.toLowerCase() === (user.email || "").toLowerCase()) return go("#/profile", ["success", "Email unchanged."]);
      return checkPassword(get("current_password")).then(function (ok) {
        if (!ok) return go("#/profile", ["error", "Your current password is incorrect."]);
        return authCall(sb.auth.updateUser({ email: email }, { emailRedirectTo: baseUrl() })).then(function (d) {
          user = d.user;
          go("#/profile", ["success", "Check " + email + " for a confirmation link to finish changing your email."]);
        });
      });
    },
    profilePassword: function (get) {
      var pw = get("password");
      if (pw.length < 8 || pw.length > 200) return go("#/profile", ["error", "New password must be at least 8 characters."]);
      if (pw !== get("confirm")) return go("#/profile", ["error", "The two new passwords don't match."]);
      return checkPassword(get("current_password")).then(function (ok) {
        if (!ok) return go("#/profile", ["error", "Your current password is incorrect."]);
        return authCall(sb.auth.updateUser({ password: pw }))
          .then(function () { return sb.auth.signOut({ scope: "others" }); })
          .then(function () { go("#/profile", ["success", "Password updated. Other devices have been signed out."]); });
      });
    },
    deleteAccount: function (get) {
      if (get("confirm_username").trim().toLowerCase() !== username().toLowerCase()) return go("#/profile", ["error", "The username you typed doesn't match your account."]);
      if (!window.confirm("Delete your account and all of its data permanently?")) return;
      return checkPassword(get("current_password")).then(function (ok) {
        if (!ok) return go("#/profile", ["error", "Your current password is incorrect."]);
        return q(sb.rpc("delete_my_account"))
          .then(function () { return sb.auth.signOut({ scope: "local" }); })
          .then(function () { user = null; go("#/login", ["success", "Your account has been deleted."]); });
      });
    },
  };

  var clicks = {
    logout: function () {
      return sb.auth.signOut().then(function () { user = null; go("#/login", ["success", "You have been logged out."]); });
    },
    toggleJob: function (el) {
      return q(sb.from("jobs").update({ active: el.dataset.active !== "true" }).eq("id", el.dataset.id)).then(function () { go("#/jobs"); });
    },
    deleteJob: function (el) {
      if (!window.confirm("Delete this job and all its shift records?")) return;
      return q(sb.from("jobs").delete().eq("id", el.dataset.id)).then(function () { go("#/jobs", ["success", "Job and its shifts deleted."]); });
    },
    deleteShift: function (el) {
      if (!window.confirm("Delete this shift?")) return;
      return q(sb.from("shifts").delete().eq("id", el.dataset.id)).then(function () { go(location.hash, ["success", "Shift deleted."]); });
    },
    signOutOthers: function () {
      return sb.auth.signOut({ scope: "others" }).then(function (res) {
        if (res && res.error) throw res.error;
        go("#/profile", ["success", "Signed out of all other devices."]);
      });
    },
    exportCsv: function () {
      return loadShifts().then(function (rows) {
        var lines = [["Job", "Date", "Clock In", "Clock Out", "Break Minutes", "Hours", "Hourly Rate CAD", "Gross Pay CAD", "Notes"]];
        rows.forEach(function (s) {
          lines.push([s.jobName, s.startTime.slice(0, 10), s.startTime.slice(11, 16), s.endTime ? s.endTime.slice(11, 16) : "OPEN", s.breakMinutes, shiftHours(s), s.hourlyRate, shiftPay(s), s.notes]);
        });
        var csv = lines.map(function (l) { return l.map(csvCell).join(","); }).join("\r\n") + "\r\n";
        var url = URL.createObjectURL(new Blob([csv], { type: "text/csv;charset=utf-8" }));
        var a = document.createElement("a");
        a.href = url; a.download = "work-timesheet.csv";
        document.body.appendChild(a); a.click(); a.remove();
        setTimeout(function () { URL.revokeObjectURL(url); }, 1000);
      });
    },
  };

  function handleError(e) {
    setFlash("error", friendlyError(e));
    render();
  }

  document.addEventListener("submit", function (ev) {
    var form = ev.target;
    var handler = forms[form.dataset && form.dataset.form];
    if (!handler) return;
    ev.preventDefault();
    var fd = new FormData(form);
    var get = function (k) { var v = fd.get(k); return typeof v === "string" ? v : ""; };
    var buttons = form.querySelectorAll("button");
    buttons.forEach(function (b) { b.disabled = true; });
    Promise.resolve()
      .then(function () { return handler(get); })
      .catch(handleError)
      .then(function () { if (document.body.contains(form)) buttons.forEach(function (b) { b.disabled = false; }); });
  });

  document.addEventListener("click", function (ev) {
    var el = ev.target.closest && ev.target.closest("[data-click]");
    if (!el || !clicks[el.dataset.click]) return;
    ev.preventDefault();
    el.disabled = true;
    Promise.resolve()
      .then(function () { return clicks[el.dataset.click](el); })
      .catch(handleError)
      .then(function () { el.disabled = false; });
  });

  // ---------- start ----------

  sb.auth.getSession().then(function (res) {
    var session = res.data && res.data.session;
    user = session ? session.user : null;

    // Handle links coming back from Supabase emails (confirm signup, reset password, change email).
    var search = new URLSearchParams(location.search);
    var hashParams = new URLSearchParams(location.hash.replace(/^#/, ""));
    if (hashParams.get("error_description")) {
      setFlash("error", hashParams.get("error_description"));
      history.replaceState(null, "", location.pathname + "#/login");
    } else if (search.has("recovery")) {
      history.replaceState(null, "", location.pathname + (user ? "#/reset" : "#/login"));
    } else if (hashParams.get("access_token") || search.has("code")) {
      history.replaceState(null, "", location.pathname + "#/");
    }

    sb.auth.onAuthStateChange(function (event, session) {
      var before = user ? user.id : null;
      user = session ? session.user : null;
      // Defer so Supabase finishes its own work before we query again.
      if (event === "PASSWORD_RECOVERY") setTimeout(function () { go("#/reset"); }, 0);
      else if (before !== (user ? user.id : null)) setTimeout(render, 0);
    });
    window.addEventListener("hashchange", render);
    render();
  });
})();
