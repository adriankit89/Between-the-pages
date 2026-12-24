/* Between the Pages account + cloud backup layer.
   Local use remains available without an account. Cloud operations require sign-in. */
(() => {
  'use strict';
  const SUPABASE_URL = 'https://vhuzxjzijliwfogvjacc.supabase.co';
  const SUPABASE_PUBLISHABLE_KEY = 'sb_publishable_mOfPT8PmG4ep444ikNUkKQ_DJLfX2TS';
  const BACKUP_URL = 'https://between-the-pages.akitajewski.workers.dev/backup';
  let client = null;
  let authUser = null;
  let authReady = false;
  let authMode = 'signin';

  const $ = (id) => document.getElementById(id);
  const safeText = (value) => String(value || '').replace(/[&<>"']/g, c => ({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
  const message = (text, error = false) => {
    const node = $('btpAuthMessage');
    if (node) { node.textContent = text; node.style.color = error ? 'var(--danger-ink,#8c3d3b)' : 'var(--green)'; }
  };
  const session = async () => {
    if (!client) return null;
    const { data, error } = await client.auth.getSession();
    if (error) throw error;
    return data.session;
  };
  const renderAuthMode = () => {
    const signInPanel = $('btpSignInPanel'), createPanel = $('btpCreateAccountPanel');
    if (signInPanel) signInPanel.hidden = authMode !== 'signin';
    if (createPanel) createPanel.hidden = authMode !== 'create';
  };
  const AUTO_BACKUP_KEY = 'btp_cloud_auto_backup_v1';
  const LAST_CLOUD_BACKUP_KEY = 'btp_cloud_backup_last_success_v1';
  let autoBackupEnabled = true;
  let lastCloudBackupAt = null;
  let queuedSnapshot = null;
  let uploadTimer = null;
  let uploadInFlight = false;
  let retryCount = 0;
  const readBackupPreferences = () => {
    try {
      const saved = localStorage.getItem(AUTO_BACKUP_KEY);
      autoBackupEnabled = saved === null ? true : saved === 'on';
      lastCloudBackupAt = localStorage.getItem(LAST_CLOUD_BACKUP_KEY) || null;
    } catch (_) { autoBackupEnabled = true; }
  };
  const cloudBackupStatus = (messageText) => {
    const node = $('btpCloudBackupStatus');
    if (!node) return;
    if (messageText) { node.textContent = messageText; return; }
    node.textContent = lastCloudBackupAt
      ? 'Last successful cloud backup: ' + new Date(lastCloudBackupAt).toLocaleString() + '.'
      : 'No cloud backup has completed from this device yet.';
  };
  const rememberSuccessfulBackup = (updatedAt) => {
    lastCloudBackupAt = updatedAt || new Date().toISOString();
    try { localStorage.setItem(LAST_CLOUD_BACKUP_KEY, lastCloudBackupAt); } catch (_) {}
    cloudBackupStatus();
  };
  function queueAutomaticBackup() {
    if (!authUser || !autoBackupEnabled) return;
    retryCount = 0;
    try { queuedSnapshot = JSON.parse(JSON.stringify(data)); }
    catch (_) { cloudBackupStatus('Could not prepare the cloud backup. Your on-device copy is unchanged.'); return; }
    clearTimeout(uploadTimer);
    cloudBackupStatus('Changes saved on this device. Cloud backup scheduled…');
    uploadTimer = setTimeout(runAutomaticBackup, 5000);
  }
  async function runAutomaticBackup() {
    if (!authUser || !autoBackupEnabled || !queuedSnapshot || uploadInFlight) return;
    if (!navigator.onLine) {
      cloudBackupStatus('Offline. Your changes are safe on this device; cloud backup will retry when you reconnect.');
      return;
    }
    const snapshot = queuedSnapshot;
    queuedSnapshot = null;
    uploadInFlight = true;
    cloudBackupStatus('Backing up your latest changes…');
    try {
      const result = await cloudRequest('POST', snapshot);
      rememberSuccessfulBackup(result.updated_at);
      retryCount = 0;
      if (queuedSnapshot) {
        clearTimeout(uploadTimer);
        uploadTimer = setTimeout(runAutomaticBackup, 1200);
      }
    } catch (error) {
      if (!queuedSnapshot) queuedSnapshot = snapshot;
      retryCount += 1;
      if (retryCount <= 3) {
        const delay = Math.min(30000, 5000 * Math.pow(2, retryCount - 1));
        cloudBackupStatus('Cloud backup failed. Retrying shortly. Your on-device data is safe.');
        clearTimeout(uploadTimer);
        uploadTimer = setTimeout(runAutomaticBackup, delay);
      } else {
        cloudBackupStatus('Cloud backup could not complete: ' + (error.message || 'connection error') + ' Your on-device data is safe. We will try again when you reconnect or make another change.');
      }
    } finally {
      uploadInFlight = false;
    }
  }
  function hookSaveForAutomaticBackup() {
    if (typeof window.save !== 'function' || window.save.__btpCloudHooked) return;
    const originalSave = window.save;
    const wrappedSave = function() {
      const saved = originalSave.apply(this, arguments);
      if (saved) queueAutomaticBackup();
      return saved;
    };
    wrappedSave.__btpCloudHooked = true;
    window.save = wrappedSave;
  }
  const renderStatus = () => {
    const node = $('btpAccountStatus');
    if (!node) return;
    if (!authReady) { node.textContent = 'Connecting securely…'; return; }
    node.textContent = authUser
      ? 'Signed in as ' + authUser.email + '. Cloud backup is available.'
      : 'You are using local mode. Sign in or create an account to use cloud backup.';
    const signed = $('btpSignedInActions'), forms = $('btpAuthForms'), signout = $('btpSignOut');
    if (signed) signed.hidden = !authUser;
    if (forms) forms.hidden = !!authUser;
    if (signout) signout.hidden = !authUser;
    renderAuthMode();
    const toggle = $('btpAutoBackupToggle');
    if (toggle) toggle.checked = autoBackupEnabled;
    cloudBackupStatus();
  };
  const refreshPanel = () => { renderStatus(); };
  async function cloudRequest(method, body) {
    const current = await session();
    if (!current?.access_token) throw new Error('Please sign in again to continue.');
    const response = await fetch(BACKUP_URL, {
      method,
      headers: { 'Authorization': 'Bearer ' + current.access_token, ...(body ? {'Content-Type':'application/json'} : {}) },
      ...(body ? { body: JSON.stringify(body) } : {})
    });
    let result = {};
    try { result = await response.json(); } catch (_) {}
    if (!response.ok) {
      const diagnostics = [result.stage ? 'Stage: ' + result.stage : '', result.detail ? 'Detail: ' + result.detail : ''].filter(Boolean).join('\n');
      throw new Error((result.error || 'Cloud backup request failed (' + response.status + ').') + (diagnostics ? '\n' + diagnostics : ''));
    }
    return result;
  }
  async function signUp() {
    const email = $('btpAuthEmail')?.value.trim();
    const password = $('btpCreatePassword')?.value || '';
    const confirm = $('btpAuthConfirm')?.value || '';
    if (!email) return message('Enter your email address.', true);
    if (password.length < 12) return message('Your password must be at least 12 characters.', true);
    if (password !== confirm) return message('The passwords do not match.', true);
    message('Creating your account…');
    const { data, error } = await client.auth.signUp({
      email, password,
      options: { emailRedirectTo: window.location.origin + window.location.pathname }
    });
    if (error) return message(error.message, true);
    if (data.session) {
      authUser = data.user; refreshPanel();
      message('Account created and signed in. Your existing library is still on this device. Choose Back up this device to save it to the cloud.');
    } else {
      message('Account created. Check your email and confirm your address, then come back here and sign in.');
    }
  }
  async function signIn() {
    const email = $('btpAuthEmail')?.value.trim();
    const password = $('btpAuthPassword')?.value || '';
    if (!email || !password) return message('Enter your email address and password.', true);
    message('Signing in…');
    const { data, error } = await client.auth.signInWithPassword({ email, password });
    if (error) return message(error.message, true);
    authUser = data.user; refreshPanel();
    message('Signed in. Your local library has not been changed. Choose whether to back it up or restore an existing cloud copy.');
  }
  async function forgotPassword() {
    const email = $('btpAuthEmail')?.value.trim();
    if (!email) return message('Enter your email address first, then choose Forgot password.', true);
    message('Sending password reset email…');
    const { error } = await client.auth.resetPasswordForEmail(email, {
      redirectTo: window.location.origin + window.location.pathname + '?resetPassword=1'
    });
    if (error) return message(error.message, true);
    message('If an account exists for that address, a password reset email has been sent. Check your inbox and spam folder.');
  }
  async function signOut() {
    const { error } = await client.auth.signOut();
    if (error) return message(error.message, true);
    authUser = null; refreshPanel(); message('Signed out. Your local library is still available on this device.');
  }
  async function backupDevice() {
    if (!authUser) return message('Sign in to use cloud backup.', true);
    if (!confirm('Back up the library currently on this device to your account? This replaces the previous cloud backup for this account.')) return;
    message('Uploading your library…');
    try {
      const result = await cloudRequest('POST', data);
      rememberSuccessfulBackup(result.updated_at);
      message('Cloud backup saved successfully' + (result.updated_at ? ' (' + new Date(result.updated_at).toLocaleString() + ').' : '.'));
    } catch (error) { message(error.message, true); }
  }
  async function restoreCloud() {
    if (!authUser) return message('Sign in to restore a cloud backup.', true);
    message('Checking your cloud backup…');
    try {
      const result = await cloudRequest('GET');
      const backup = result.backup;
      if (!backup || !Array.isArray(backup.books)) throw new Error('The cloud backup does not look like a valid Between the Pages library.');
      const count = backup.books.length;
      if (!confirm('Cloud backup found: ' + count + ' saved record' + (count === 1 ? '' : 's') + '. Restoring will replace the library currently stored in this browser. Export a local JSON backup first if you want to keep both. Continue?')) {
        message('Cloud restore cancelled. Your current library has not been changed.');
        return;
      }
      const previousData = data;
      backup.yearChallenges = backup.yearChallenges || {};
      backup.coverCache = backup.coverCache || {};
      backup.coverSuggestions = backup.coverSuggestions || {};
      backup.coverLocked = backup.coverLocked || {};
      backup.settings = backup.settings || {};
      data = backup;
      if (typeof save !== 'function' || !save()) {
        data = previousData;
        throw new Error('The cloud backup was downloaded, but this device could not save it. Your existing library has been kept.');
      }
      if (typeof applyTheme === 'function') applyTheme();
      if (typeof render === 'function') render();
      message('Cloud backup restored (' + count + ' saved record' + (count === 1 ? '' : 's') + '). Your library is now saved on this device.');
    } catch (error) { message(error.message, true); }
  }

  let yearReviewPayload = null, yearReviewBlob = null, yearReviewUrl = null;
  function yearReviewStats(payload) {
    const year = String(payload.year || 2026);
    const books = (payload.backup.books || []).filter(b => {
      if (b.status !== 'read') return false;
      const date = String(b.dateRead || '');
      const historicMonth = String(b.readMonth || '');
      const y = /^\d{4}$/.test(String(b.readYear || '')) ? String(b.readYear) :
        (/^\d{4}-\d{2}$/.test(historicMonth) ? historicMonth.slice(0, 4) : date.slice(0, 4));
      return y === year;
    }).sort((a,b) => String(a.readMonth || a.dateRead || '').localeCompare(String(b.readMonth || b.dateRead || '')));
    const rated = books.filter(b => Number(b.rating) > 0);
    const authors = new Set(books.map(b => String(b.author || '').trim()).filter(Boolean));
    const pages = books.reduce((n,b) => n + (Number(b.pages) > 0 ? Number(b.pages) : 0), 0);
    const average = rated.length ? rated.reduce((n,b) => n + Number(b.rating), 0) / rated.length : null;
    const months = Array(12).fill(0);
    books.forEach(b => {
      const historicMonth = String(b.readMonth || '');
      const date = String(b.dateRead || '');
      const monthText = /^\d{4}-\d{2}$/.test(historicMonth) ? historicMonth.slice(5,7) : date.slice(5,7);
      const monthYear = /^\d{4}-\d{2}$/.test(historicMonth) ? historicMonth.slice(0,4) : date.slice(0,4);
      const m = monthYear === year && /^\d{2}$/.test(monthText) ? Number(monthText) : 0;
      if (m >= 1 && m <= 12) months[m-1]++;
    });
    return {year,books,rated,authors:authors.size,pages,average,fiveStars:rated.filter(b=>Number(b.rating)>=5).length,months};
  }
  function renderYearReview(payload) {
    yearReviewPayload = payload;
    yearReviewBlob = null;
    if (yearReviewUrl) URL.revokeObjectURL(yearReviewUrl);
    yearReviewUrl = null;
    const x = yearReviewStats(payload), host = $('btpYearReviewResult');
    if (!host) return;
    const monthNames = ['Jan','Feb','Mar','Apr','May','Jun','Jul','Aug','Sep','Oct','Nov','Dec'];
    const peak = Math.max(0,...x.months);
    const monthRows = x.months.map((n,i) => '<div style="display:flex;gap:8px;align-items:center;margin:5px 0"><span style="width:30px;font-size:12px">'+monthNames[i]+'</span><span style="flex:1;background:var(--line);height:8px;border-radius:8px;overflow:hidden"><i style="display:block;background:var(--green);height:8px;width:'+(peak?Math.round(n/peak*100):0)+'%"></i></span><b>'+n+'</b></div>').join('');
    const covers = x.books.map(b => {
      const src = data.coverCache?.[b.id] || payload.backup.coverCache?.[b.id] || b.coverUrl || b.cover || b.cover_url || '';
      return '<div style="aspect-ratio:2/3;background:var(--rose);border-radius:7px;overflow:hidden;display:flex;align-items:center;justify-content:center;text-align:center;font:600 12px Georgia;padding:5px">'+
        (/^https:\/\/[^"'<> ]+$/i.test(String(src)) ? '<img src="'+safeText(src)+'" alt="'+safeText(b.title||'Book')+'" style="width:100%;height:100%;object-fit:cover">' : safeText(b.title||'Book'))+'</div>';
    }).join('');
    host.innerHTML = '<div style="border-top:1px solid var(--line);margin-top:18px;padding-top:16px">'+
      '<span class="arc-eyebrow">PRIVATE · NOT SHARED</span><h3>Your '+x.year+' between the pages</h3>'+
      '<p class="arc-help">Read-only preview from your private cloud backup. Only books marked Finished with a completion date or recorded historic month in '+x.year+' are included. Historic months do not imply an exact completion day. Nothing has been sent or shared.</p>'+
      '<div style="display:grid;grid-template-columns:repeat(2,minmax(0,1fr));gap:8px;margin:14px 0">'+
      [[''+x.books.length,'Books finished'],[x.pages.toLocaleString(),'Pages listed'],[x.average===null?'—':x.average.toFixed(1)+'★','Average rating'],[''+x.authors,'Authors']].map(v=>'<div class="arc-panel" style="margin:0;padding:13px"><strong style="font-size:25px">'+v[0]+'</strong><div class="arc-help">'+v[1]+'</div></div>').join('')+'</div>'+
      '<p class="arc-help">'+x.fiveStars+' five-star reads · Page total includes only recorded page counts.</p><h4>Month by month</h4>'+monthRows+
      '<h4 style="margin-top:18px">Your completed books</h4><div style="display:grid;grid-template-columns:repeat(4,minmax(0,1fr));gap:8px">'+(covers||'<p class="arc-help">No completed books found for this year.</p>')+'</div>'+
      '<div class="arc-actions" style="margin-top:16px"><button type="button" id="btpYearMakeImage" '+(x.books.length?'':'disabled')+'>Create share image</button><button type="button" class="secondary" id="btpYearDownload" disabled>Save image</button></div>'+
      '<div id="btpYearImagePreview" style="margin-top:12px"></div>'+
      '<div class="arc-actions" style="margin-top:10px;flex-wrap:wrap">'+
      '<button type="button" class="secondary" id="btpYearShare" disabled><span aria-hidden="true">↗</span> Share image</button></div>'+
      '<p class="arc-help">Share your Year in Review image using the iPhone share sheet. Choose Instagram, Facebook, WhatsApp, Messages or another available app.</p></div>';;
    }).join('');
    host.innerHTML = '<div style="border-top:1px solid var(--line);margin-top:18px;padding-top:16px">'+
      '<span class="arc-eyebrow">PRIVATE · NOT SHARED</span><h3>Your '+x.year+' between the pages</h3>'+
      '<p class="arc-help">Read-only preview from your private cloud backup. Only books marked Finished with a completion date or recorded historic month in '+x.year+' are included. Historic months do not imply an exact completion day. Nothing has been sent or shared.</p>'+
      '<div style="display:grid;grid-template-columns:repeat(2,minmax(0,1fr));gap:8px;margin:14px 0">'+
      [[''+x.books.length,'Books finished'],[x.pages.toLocaleString(),'Pages listed'],[x.average===null?'—':x.average.toFixed(1)+'★','Average rating'],[''+x.authors,'Authors']].map(v=>'<div class="arc-panel" style="margin:0;padding:13px"><strong style="font-size:25px">'+v[0]+'</strong><div class="arc-help">'+v[1]+'</div></div>').join('')+'</div>'+
      '<p class="arc-help">'+x.fiveStars+' five-star reads · Page total includes only recorded page counts.</p><h4>Month by month</h4>'+monthRows+
      '<h4 style="margin-top:18px">Your completed books</h4><div style="display:grid;grid-template-columns:repeat(4,minmax(0,1fr));gap:8px">'+(covers||'<p class="arc-help">No completed books found for this year.</p>')+'</div>'+
      '<div class="arc-actions" style="margin-top:16px"><button type="button" id="btpYearMakeImage" '+(x.books.length?'':'disabled')+'>Create share image</button><button type="button" class="secondary" id="btpYearDownload" disabled>Save image</button></div>'+
      '<div id="btpYearImagePreview" style="margin-top:12px"></div>'+
      '<div class="arc-actions" style="margin-top:10px;flex-wrap:wrap">'+
      [
        {name:'Instagram',key:'instagram',logo:'<svg viewBox="0 0 24 24" aria-hidden="true" style="width:19px;height:19px;vertical-align:middle;margin-right:7px"><defs><linearGradient id="btpIg" x1="0" y1="1" x2="1" y2="0"><stop offset="0" stop-color="#feda75"/><stop offset=".5" stop-color="#d62976"/><stop offset="1" stop-color="#4f5bd5"/></linearGradient></defs><rect x="3" y="3" width="18" height="18" rx="5" fill="none" stroke="url(#btpIg)" stroke-width="2.4"/><circle cx="12" cy="12" r="4" fill="none" stroke="#d62976" stroke-width="2"/><circle cx="17.5" cy="6.8" r="1.2" fill="#d62976"/></svg>'},
        {name:'Facebook',key:'facebook',logo:'<svg viewBox="0 0 24 24" aria-hidden="true" style="width:19px;height:19px;vertical-align:middle;margin-right:7px"><circle cx="12" cy="12" r="11" fill="#1877f2"/><path fill="#fff" d="M13.5 20v-7h2.4l.4-2.8h-2.8V8.4c0-.8.3-1.4 1.4-1.4h1.5V4.5c-.3 0-1.2-.1-2.2-.1-2.2 0-3.7 1.3-3.7 3.8v2.1H8v2.8h2.5v7z"/></svg>'},
        {name:'WhatsApp',key:'whatsapp',logo:'<svg viewBox="0 0 24 24" aria-hidden="true" style="width:19px;height:19px;vertical-align:middle;margin-right:7px"><circle cx="12" cy="11.5" r="9" fill="#25d366"/><path d="M7.5 18.5 6.8 21l3.1-1.1" fill="#25d366"/><path d="M9 7.5c-.5-.8-1-.6-1.3-.1-.5.7-.8 1.5-.4 2.5.8 2 2.8 4.1 5 4.9 1 .3 1.8 0 2.4-.6.5-.5.5-1 .1-1.3l-1.5-.9c-.3-.2-.6-.1-.8.2l-.6.7c-1.1-.4-2.1-1.4-2.6-2.5l.6-.7c.2-.3.2-.6 0-.9z" fill="#fff"/></svg>'}
      ].map(p=>'<button type="button" class="secondary" data-btp-year-platform="'+p.key+'" disabled>'+p.logo+p.name+'</button>').join('')+'<button type="button" class="secondary" id="btpYearShare" disabled>More sharing options</button></div>'+
      '<p class="arc-help">These buttons share the generated image through the iPhone share sheet. Choose Instagram, Facebook or WhatsApp there; direct posting is controlled by each app. More sharing options opens the same share sheet.</p></div>';
  }
  async function createYearReviewImage() {
    if (!yearReviewPayload) throw new Error('Load your preview first.');
    const x = yearReviewStats(yearReviewPayload), c = document.createElement('canvas');
    const g = c.getContext('2d');
    const featured = x.books.slice(0, 12);
    c.width = 1200; c.height = 1800;

    // Warm timber background and the compact Between the Pages header.
    const wood = g.createLinearGradient(0,0,1200,1800);
    wood.addColorStop(0,'#70401f'); wood.addColorStop(.45,'#4b2918'); wood.addColorStop(1,'#754323');
    g.fillStyle=wood; g.fillRect(0,0,c.width,c.height);
    g.fillStyle='#24150f'; g.fillRect(28,28,1144,1744);
    const inner=g.createLinearGradient(0,0,1200,0);
    inner.addColorStop(0,'#563019');inner.addColorStop(.5,'#774526');inner.addColorStop(1,'#563019');
    g.fillStyle=inner;g.fillRect(42,42,1116,1716);

    // Fine timber grain, kept subtle so it does not compete with covers or figures.
    g.save();g.globalAlpha=.10;g.strokeStyle='#e3b77a';g.lineWidth=1;
    for(let y=55;y<1750;y+=23){g.beginPath();g.moveTo(45,y);g.bezierCurveTo(330,y-5,760,y+7,1155,y-2);g.stroke();}
    g.restore();

    // Green open-book mark.
    g.save();g.translate(600,88);g.fillStyle='#174c32';g.strokeStyle='#d7b36d';g.lineWidth=4;
    g.beginPath();g.moveTo(-8,-2);g.quadraticCurveTo(-75,-42,-130,-22);g.lineTo(-130,38);g.quadraticCurveTo(-65,20,-8,54);g.closePath();g.fill();g.stroke();
    g.beginPath();g.moveTo(8,-2);g.quadraticCurveTo(75,-42,130,-22);g.lineTo(130,38);g.quadraticCurveTo(65,20,8,54);g.closePath();g.fill();g.stroke();
    g.strokeStyle='#e7d3a5';g.lineWidth=3;
    for(let yy=-10;yy<28;yy+=14){g.beginPath();g.moveTo(25,yy);g.quadraticCurveTo(72,yy-14,105,yy-9);g.stroke();g.beginPath();g.moveTo(-25,yy);g.quadraticCurveTo(-72,yy-14,-105,yy-9);g.stroke();}
    g.restore();

    g.textAlign='center';g.fillStyle='#f5e5c5';g.shadowColor='#160d08';g.shadowBlur=7;
    g.font='bold 66px Georgia';g.fillText('Between the Pages',600,190);
    g.font='italic 42px Georgia';g.fillText('Year in Review',600,246);
    g.shadowBlur=0;

    function plaque(x0,y0,w,h,label,value){
      const p=g.createLinearGradient(x0,y0,x0,y0+h);
      p.addColorStop(0,'#f8e7bd');p.addColorStop(.5,'#e8c98c');p.addColorStop(1,'#c99a55');
      g.fillStyle='#392315';g.fillRect(x0-5,y0-5,w+10,h+10);
      g.fillStyle=p;g.fillRect(x0,y0,w,h);
      g.strokeStyle='#80501f';g.lineWidth=4;g.strokeRect(x0+3,y0+3,w-6,h-6);
      g.fillStyle='#21432e';g.textAlign='center';g.font='bold 25px Georgia';g.fillText(label,x0+w/2,y0+39);
      g.font='bold 48px Georgia';g.fillText(value,x0+w/2,y0+91);
    }
    plaque(475,278,250,74,'YEAR',x.year);

    function shelf(y){
      const s=g.createLinearGradient(0,y,0,y+28);
      s.addColorStop(0,'#c58a4c');s.addColorStop(.35,'#8b512b');s.addColorStop(1,'#4b2817');
      g.fillStyle=s;g.fillRect(35,y,1130,30);
      g.strokeStyle='#d19a5d';g.lineWidth=3;g.strokeRect(35,y,1130,30);
      g.strokeStyle='#3a1e12';g.lineWidth=2;g.beginPath();g.moveTo(35,y+27);g.lineTo(1165,y+27);g.stroke();
    }
    function fallbackCover(book, x0, y0, w, h, index){
      const palettes=[['#173653','#d6b56e'],['#28708a','#f4e1b4'],['#254b37','#e6d1a0'],['#b5c7ca','#253d4c'],['#a64b35','#f8dfb0'],['#e9d8b7','#40291c']];
      const colors=palettes[index%palettes.length], grad=g.createLinearGradient(x0,y0,x0+w,y0+h);
      grad.addColorStop(0,colors[0]);grad.addColorStop(1,'#211b1a');
      g.fillStyle=grad;g.fillRect(x0,y0,w,h);
      g.strokeStyle=colors[1];g.lineWidth=3;g.strokeRect(x0+8,y0+8,w-16,h-16);
      g.fillStyle=colors[1];g.textAlign='center';g.font='bold 20px Georgia';
      const words=String(book.title||'A Novel').split(/\s+/);let lines=[],line='';
      words.forEach(word=>{const next=line?line+' '+word:word;if(g.measureText(next).width>w-28&&line){lines.push(line);line=word;}else line=next;});
      if(line)lines.push(line);
      lines.slice(0,5).forEach((v,i)=>g.fillText(v,x0+w/2,y0+95+i*28));
      g.font='14px Georgia';g.fillText(String(book.author||'').slice(0,24),x0+w/2,y0+h-22);
    }
    async function drawCover(book,x0,y0,w,h,index){
      const src=data.coverCache?.[book.id]||yearReviewPayload.backup.coverCache?.[book.id]||book.coverUrl||book.cover||book.cover_url||'';
      if(/^https:\/\/[^"'<> ]+$/i.test(String(src))){
        try{
          const im=new Image();im.crossOrigin='anonymous';
          await new Promise((resolve,reject)=>{im.onload=resolve;im.onerror=reject;im.src=src;});
          g.fillStyle='#24150f';g.fillRect(x0-4,y0-4,w+8,h+8);
          const scale=Math.max(w/im.width,h/im.height),dw=im.width*scale,dh=im.height*scale;
          g.save();g.beginPath();g.rect(x0,y0,w,h);g.clip();g.drawImage(im,x0+(w-dw)/2,y0+(h-dh)/2,dw,dh);g.restore();
          return;
        }catch(_){}
      }
      fallbackCover(book,x0,y0,w,h,index);
    }

    // Two equal shelves, six real BTP covers on each.
    const coverW=166,coverH=258,gap=18,startX=51;
    for(let i=0;i<12;i++){
      const book=featured[i],col=i%6,row=Math.floor(i/6);
      const xx=startX+col*(coverW+gap), yy=row===0?405:735;
      if(book) await drawCover(book,xx,yy,coverW,coverH,i);
      else {
        g.fillStyle='#3d291c';g.fillRect(xx,yy,coverW,coverH);
        g.strokeStyle='#bd9255';g.lineWidth=3;g.strokeRect(xx+7,yy+7,coverW-14,coverH-14);
      }
    }
    shelf(690); shelf(1020);

    // Twelve plain monthly spines. The number is the number of books completed in that month.
    const monthNames=['JAN','FEB','MAR','APR','MAY','JUN','JUL','AUG','SEP','OCT','NOV','DEC'];
    const spineColors=['#174c3d','#71333b','#42552d','#874d54','#294b3b','#7d302e','#234d6b','#5b542b','#51406c','#98501f','#244d40','#244e69'];
    const spineX=43,spineY=1070,spineW=84,spineH=292,spineGap=10;
    for(let i=0;i<12;i++){
      const xx=spineX+i*(spineW+spineGap), grad=g.createLinearGradient(xx,spineY,xx+spineW,spineY);
      grad.addColorStop(0,'#17100d');grad.addColorStop(.18,spineColors[i]);grad.addColorStop(.82,spineColors[i]);grad.addColorStop(1,'#17100d');
      g.fillStyle=grad;g.fillRect(xx,spineY,spineW,spineH);
      g.strokeStyle='#c79a58';g.lineWidth=3;g.strokeRect(xx+2,spineY+2,spineW-4,spineH-4);
      g.strokeStyle='#e1bd7c';g.lineWidth=2;
      g.beginPath();g.moveTo(xx+8,spineY+20);g.lineTo(xx+spineW-8,spineY+20);g.moveTo(xx+8,spineY+spineH-20);g.lineTo(xx+spineW-8,spineY+spineH-20);g.stroke();
      g.textAlign='center';g.fillStyle='#f5dfaa';g.font='bold 24px Georgia';g.fillText(monthNames[i],xx+spineW/2,spineY+82);
      g.fillStyle='#fff0c9';g.font='bold 42px Georgia';g.fillText(String(x.months[i]||0),xx+spineW/2,spineY+168);
      g.fillStyle='#d8b36e';g.font='20px Georgia';g.fillText('•  •  •',xx+spineW/2,spineY+232);
    }
    shelf(1380);

    // Annual totals: only the three headline statistics from the approved design.
    plaque(88,1440,300,112,'BOOKS READ',String(x.books.length));
    plaque(450,1440,300,112,'PAGES READ',x.pages.toLocaleString());
    plaque(812,1440,300,112,'AVERAGE RATING',x.average===null?'—':x.average.toFixed(1)+'★');

    // Timber outer frame and base.
    g.strokeStyle='#d09a5b';g.lineWidth=12;g.strokeRect(18,18,1164,1764);
    g.fillStyle='#5a301a';g.fillRect(30,1580,1140,175);
    g.strokeStyle='#b77b3e';g.lineWidth=5;g.strokeRect(30,1580,1140,175);

    yearReviewBlob=await new Promise(resolve=>c.toBlob(resolve,'image/png'));
    if(!yearReviewBlob)throw new Error('Could not create the share image.');
    yearReviewUrl=URL.createObjectURL(yearReviewBlob);
    $('btpYearImagePreview').innerHTML='<img src="'+yearReviewUrl+'" alt="Your '+x.year+' Year in Review bookshelf image" style="display:block;width:100%;max-width:520px;border-radius:14px;border:1px solid var(--line)">';
    $('btpYearDownload').disabled=false;$('btpYearShare').disabled=false;document.querySelectorAll('[data-btp-year-platform]').forEach(b=>b.disabled=false);
  }
  async function openYearReviewPlatform(platform) {
    if (!yearReviewPayload) return;
    if (!yearReviewBlob) { alert('Create your share image first.'); return; }
    // iOS does not allow a website to force a destination app's post composer.
    // Share the actual image file through the native sheet instead.
    try {
      await shareYearReview();
    } catch (error) {
      if (error && error.name !== 'AbortError') alert(error.message || 'Could not share the image.');
    }
  }
  async function makeYearReviewImage() {
    const b=$('btpYearMakeImage');if(b)b.disabled=true;
    try{await createYearReviewImage();}catch(e){alert(e.message||'Could not create image.');}
    finally{if(b)b.disabled=false;}
  }
  function downloadYearReviewImage() {
    if(!yearReviewUrl||!yearReviewPayload)return;
    const a=document.createElement('a');a.href=yearReviewUrl;a.download='between-the-pages-'+yearReviewPayload.year+'-year-in-review.png';a.click();
  }
  async function shareYearReview() {
    if(!yearReviewBlob)return;
    const file=new File([yearReviewBlob],'between-the-pages-'+yearReviewPayload.year+'-year-in-review.png',{type:'image/png'});
    if(navigator.share&&navigator.canShare&&navigator.canShare({files:[file]})){
      await navigator.share({files:[file],title:'My Year in Review',text:'My year between the pages 📚'});
    }else if(navigator.share){await navigator.share({title:'My Year in Review',text:'My year between the pages 📚'});}
    else{throw new Error('Share is not supported here. Save the image and share it from Photos.');}
  }

  async function loadYearReviewPreview() {
    const status=$('btpYearReviewStatus'),button=$('btpYearReviewLoad');
    if(!authUser){if(status)status.textContent='Sign in to your BTP account first.';return;}
    if(button)button.disabled=true;if(status)status.textContent='Securely reading your latest cloud backup…';
    try{const selected=$('btpYearReviewYear');const year=selected?Number(selected.value):getYearReviewTargetYear();const payload=await getYearReviewPreview(year);renderYearReview(payload);if(status)status.textContent='Loaded your '+year+' review from your private cloud backup. Generated '+new Date(payload.generatedAt).toLocaleString()+'.';}
    catch(e){if(status)status.textContent=e.message||'Could not load the preview.';}
    finally{if(button)button.disabled=false;}
  }

  function ukCalendarDate() {
    const parts = new Intl.DateTimeFormat('en-GB', {
      timeZone: 'Europe/London', year: 'numeric', month: 'numeric', day: 'numeric'
    }).formatToParts(new Date());
    const value = {};
    parts.forEach(part => { if (part.type !== 'literal') value[part.type] = Number(part.value); });
    return value;
  }
  function getYearReviewTargetYear() {
    const date = ukCalendarDate();
    return date.month === 12 ? date.year : date.year - 1;
  }
  function yearReviewPanelMarkup() {
    const date = ukCalendarDate();
    const inRevealWindow = date.month === 12 && date.day >= 18 && date.day <= 31;
    const archiveAvailable = date.year > 2026 || (date.year === 2026 && inRevealWindow);
    if (!inRevealWindow && !archiveAvailable) return '';
    const targetYear = getYearReviewTargetYear();
    const heading = inRevealWindow ? targetYear + ' Year in Review' : 'Year in Review archive';
    const intro = inRevealWindow
      ? 'Your year is nearly complete. Create your private reading review from your latest cloud backup.'
      : 'Revisit your reading years using your private cloud backup. Choose a year and load its review.';
    const options = Array.from({length: Math.max(1, targetYear - 2019)}, (_,i) => targetYear - i)
      .map(year => '<option value="' + year + '"' + (year === targetYear ? ' selected' : '') + '>' + year + '</option>').join('');
    return '<section class="arc-panel" id="btpYearReviewPanel">' +
      '<h3>' + heading + '</h3><p>' + intro + '</p>' +
      '<div class="field"><label for="btpYearReviewYear">Review year</label><select id="btpYearReviewYear">' + options + '</select></div>' +
      '<button type="button" id="btpYearReviewLoad">Load my Year in Review</button>' +
      '<p class="arc-help" id="btpYearReviewStatus" role="status" aria-live="polite">Your backup is only read after you press the button.</p>' +
      '<div id="btpYearReviewResult"></div></section>';
  }

  function panelMarkup() {
    return `
      <section class="arc-panel" id="btpAccountPanel">
        <h3>Account & cloud backup</h3>
        <p>Between the Pages works without an account. Your library stays on this device unless you choose to back it up. Sign in to access your private cloud backup.</p>
        <p class="arc-help" id="btpAccountStatus" role="status" aria-live="polite">Connecting securely…</p>
        <div id="btpAuthForms">
          <div class="field"><label for="btpAuthEmail">Email address</label><input id="btpAuthEmail" type="email" autocomplete="email" placeholder="you@example.com"></div>
          <div id="btpSignInPanel">
            <div class="field"><label for="btpAuthPassword">Password</label><input id="btpAuthPassword" type="password" autocomplete="current-password" placeholder="Your password"></div>
            <div class="arc-actions">
              <button type="button" id="btpSignIn">Sign in</button>
              <button type="button" class="secondary" id="btpForgot">Forgot password?</button>
              <button type="button" class="secondary" id="btpShowCreate">Create an account</button>
            </div>
          </div>
          <div id="btpCreateAccountPanel" hidden>
            <div class="field"><label for="btpCreatePassword">Create password</label><input id="btpCreatePassword" type="password" autocomplete="new-password" minlength="12" placeholder="At least 12 characters"></div>
            <div class="field"><label for="btpAuthConfirm">Confirm password</label><input id="btpAuthConfirm" type="password" autocomplete="new-password" minlength="12" placeholder="Enter your password again"></div>
            <div class="arc-actions">
              <button type="button" id="btpSignUp">Create account</button>
              <button type="button" class="secondary" id="btpShowSignIn">Back to sign in</button>
            </div>
          </div>
        </div>
        <div id="btpSignedInActions" hidden>
          <div class="arc-actions">
            <button type="button" id="btpCloudBackup">Back up this device</button>
            <button type="button" class="secondary" id="btpCloudRestore">Restore cloud backup</button>
          </div>
          <div class="field"><label><input type="checkbox" id="btpAutoBackupToggle" checked> Automatically back up after changes</label></div>
          <p class="arc-help" id="btpCloudBackupStatus" role="status" aria-live="polite">Checking cloud backup status…</p>
          <p class="arc-help">Automatic backups wait until you have stopped making changes for a few seconds. Failed uploads are retried. Restore replaces this device's current library with the saved cloud copy.</p>
        </div>
        <div class="arc-actions"><button type="button" class="secondary" id="btpSignOut" hidden>Sign out</button></div>
        <p id="btpAuthMessage" class="arc-help" role="status" aria-live="polite"></p>
      </section>
      ${yearReviewPanelMarkup()}`;
  }
  function installPanel() {
    const container = document.querySelector('.arc-settings-grid');
    if (!container || $('btpAccountPanel')) return;
    container.insertAdjacentHTML('afterbegin', panelMarkup());
    refreshPanel();
  }
  function hookSettings() {
    if (typeof window.arcSettings !== 'function' || window.arcSettings.__btpAuthWrapped) return;
    const original = window.arcSettings;
    const wrapped = function() {
      const html = original.apply(this, arguments);
      return html.replace('<div class="arc-settings-grid">', '<div class="arc-settings-grid">' + panelMarkup());
    };
    wrapped.__btpAuthWrapped = true;
    window.arcSettings = wrapped;
  }
  function hookRender() {
    if (typeof window.arcRender !== 'function' || window.arcRender.__btpAuthWrapped) return;
    const original = window.arcRender;
    const wrapped = function() {
      const result = original.apply(this, arguments);
      if (document.querySelector('.arc-settings-grid')) {
        installPanel();
        // The settings page is rebuilt on navigation. Re-apply the current
        // Supabase session to the fresh account panel so signed-in users do
        // not briefly see the sign-in form again.
        refreshPanel();
      }
      return result;
    };
    wrapped.__btpAuthWrapped = true;
    window.arcRender = wrapped;
    if (typeof window.render === 'function') window.render = wrapped;
  }
  function bindPanelEvents() {
    document.addEventListener('click', (event) => {
      const id = event.target?.id;
      const actions = {
        btpSignIn: signIn, btpSignUp: signUp, btpForgot: forgotPassword,
        btpShowCreate: () => { authMode = 'create'; renderAuthMode(); message('Create your account with a password of at least 12 characters.'); },
        btpShowSignIn: () => { authMode = 'signin'; renderAuthMode(); message(''); },
        btpSignOut: signOut, btpCloudBackup: backupDevice, btpCloudRestore: restoreCloud,
        btpYearReviewLoad: loadYearReviewPreview, btpYearMakeImage: makeYearReviewImage,
        btpYearDownload: downloadYearReviewImage, btpYearShare: shareYearReview,
      };
      if (actions[id]) actions[id]();
      const platformButton = event.target?.closest?.('[data-btp-year-platform]');
      const platform = platformButton?.dataset?.btpYearPlatform;
      if (platform) openYearReviewPlatform(platform);
    });
    document.addEventListener('change', (event) => {
      if (event.target?.id !== 'btpAutoBackupToggle') return;
      autoBackupEnabled = !!event.target.checked;
      try { localStorage.setItem(AUTO_BACKUP_KEY, autoBackupEnabled ? 'on' : 'off'); } catch (_) {}
      if (autoBackupEnabled) {
        cloudBackupStatus('Automatic cloud backup is on. Your next saved change will be backed up.');
      } else {
        clearTimeout(uploadTimer);
        queuedSnapshot = null;
        cloudBackupStatus('Automatic cloud backup is off. You can still use Back up this device.');
      }
    });
  }
  function addRecoveryPasswordForm() {
    const params = new URLSearchParams(window.location.search);
    if (params.get('resetPassword') !== '1') return;

    let observer = null;
    let completed = false;
    const show = () => {
      if (completed || $('btpNewPasswordPanel')) return;
      const host = document.querySelector('.arc-settings-grid');
      if (!host) return;
      host.insertAdjacentHTML('afterbegin', `
        <section class="arc-panel" id="btpNewPasswordPanel">
          <h3>Choose a new password</h3>
          <p class="arc-help">Use the link from your reset email to set a new password. If this link has expired, request another reset email.</p>
          <div class="field"><label for="btpNewPassword">New password</label><input id="btpNewPassword" type="password" minlength="12" autocomplete="new-password"></div>
          <div class="field"><label for="btpNewPasswordConfirm">Confirm new password</label><input id="btpNewPasswordConfirm" type="password" minlength="12" autocomplete="new-password"></div>
          <button type="button" id="btpSaveNewPassword">Save new password</button>
          <p id="btpResetMessage" class="arc-help" role="status" aria-live="polite"></p>
        </section>`);
      // We only need to watch for the settings page to appear. Disconnect now:
      // otherwise removing the completed form can cause the observer to add it again.
      observer?.disconnect();

      $('btpSaveNewPassword').addEventListener('click', async () => {
        const button = $('btpSaveNewPassword');
        const a = $('btpNewPassword')?.value || '';
        const b = $('btpNewPasswordConfirm')?.value || '';
        const out = $('btpResetMessage');
        if (a.length < 12) { out.textContent = 'Use at least 12 characters.'; return; }
        if (a !== b) { out.textContent = 'The passwords do not match.'; return; }

        button.disabled = true;
        out.textContent = 'Saving your new password…';
        try {
          // Supabase exchanges the recovery link for a session during client
          // initialisation. Check that session exists before attempting the update.
          const { data: sessionData, error: sessionError } = await client.auth.getSession();
          if (sessionError) throw sessionError;
          if (!sessionData?.session?.access_token) {
            throw new Error('This password reset link is invalid, expired, or has already been used. Please request a new reset email.');
          }

          const { data: updated, error } = await client.auth.updateUser({ password: a });
          if (error) throw error;

          completed = true;
          observer?.disconnect();
          // Remove the recovery query and any token hash from the address bar.
          window.history.replaceState({}, '', window.location.pathname);
          $('btpNewPasswordPanel')?.remove();

          authUser = updated?.user || sessionData.session.user;
          authReady = true;
          refreshPanel();
          message('Password updated successfully. You are now signed in with your new password.');
        } catch (error) {
          if (out) out.textContent = error?.message || 'We could not update your password. Please request a new reset email and try again.';
          if (button) button.disabled = false;
        }
      });
    };

    observer = new MutationObserver(show);
    observer.observe(document.body, { childList: true, subtree: true });
    show();
  }

  async function getYearReviewPreview(year = 2026) {
    if (!authUser || !client) throw new Error('Sign in to create your private Year in Review preview.');
    const requestedYear = Number(year);
    if (!Number.isInteger(requestedYear) || requestedYear < 2000 || requestedYear > 2100) {
      throw new Error('Choose a valid review year.');
    }
    // Reuse the existing authenticated, read-only GET /backup endpoint.
    // This reads the private R2 object; it never restores or modifies local data.
    const result = await cloudRequest('GET');
    if (!result.backup || !Array.isArray(result.backup.books)) {
      throw new Error('The cloud backup does not look like a valid Between the Pages library.');
    }
    return {
      success: true,
      previewOnly: true,
      year: requestedYear,
      generatedAt: new Date().toISOString(),
      backup: result.backup
    };
  }

  async function listPendingArcImports() {
    if (!authUser || !client) throw new Error('Sign in to view your pending ARC imports.');
    const { data, error } = await client.from('pending_arc_imports')
      .select('id,title,author,publisher,publication_date,cover_url,description,genre,netgalley_url,subject,received_at,status')
      .eq('status', 'pending').order('received_at', { ascending: false });
    if (error) throw error;
    return data || [];
  }
  async function updatePendingArcImport(id, status) {
    if (!authUser || !client) throw new Error('Sign in to manage ARC imports.');
    if (!['imported', 'dismissed'].includes(status)) throw new Error('Invalid import status.');
    const { data, error } = await client.from('pending_arc_imports')
      .update({ status }).eq('id', id).select('id,status').single();
    if (error) throw error;
    return data;
  }

  function start() {
    if (!window.supabase?.createClient) {
      const tag = document.createElement('script');
      tag.src = 'https://cdn.jsdelivr.net/npm/@supabase/supabase-js@2';
      tag.onload = start;
      tag.onerror = () => console.error('Could not load Supabase client library.');
      document.head.appendChild(tag);
      return;
    }
    readBackupPreferences();
    client = window.supabase.createClient(SUPABASE_URL, SUPABASE_PUBLISHABLE_KEY);
    hookSaveForAutomaticBackup();
    window.addEventListener('online', () => { if (queuedSnapshot && autoBackupEnabled) { retryCount = 0; clearTimeout(uploadTimer); uploadTimer = setTimeout(runAutomaticBackup, 1000); } });
    window.BTPAccount = {
      isSignedIn: () => !!authUser,
      getYearReviewPreview,
      listPendingArcImports,
      updatePendingArcImport
    };
    hookSettings();
    hookRender();
    bindPanelEvents();
    client.auth.getSession().then(({data, error}) => {
      if (error) console.warn('Supabase session check:', error.message);
      authUser = data?.session?.user || null;
      authReady = true;
      refreshPanel();
      if (typeof window.loadPendingArcImports === 'function') window.loadPendingArcImports();
    });
    client.auth.onAuthStateChange((_event, sessionValue) => {
      authUser = sessionValue?.user || null;
      authReady = true;
      refreshPanel();
      if (typeof window.loadPendingArcImports === 'function') window.loadPendingArcImports();
    });
    addRecoveryPasswordForm();
    if (new URLSearchParams(window.location.search).get('resetPassword') === '1') {
      setTimeout(() => { if (typeof window.arcGo === 'function') window.arcGo('backup'); }, 0);
    }
  }
  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', start);
  else start();
})();
// Cloudflare preview build trigger; no runtime behaviour changed.
