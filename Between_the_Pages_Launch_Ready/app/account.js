/* Between the Pages account + cloud backup layer.
   Local use remains available without an account. Cloud operations require sign-in. */
(() => {
  'use strict';
  const SUPABASE_URL = 'https://vhuzxjzijliwfogvjacc.supabase.co';
  const SUPABASE_PUBLISHABLE_KEY = 'sb_publishable_mOfPT8PmG4ep444ikNUkKQ_DJLfX2TS';
  const BACKUP_URL = 'https://between-the-pages.akitajewski.workers.dev/backup';
  const EMAIL_URL = 'https://between-the-pages-email.akitajewski.workers.dev';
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
      const y = /^\d{4}$/.test(String(b.readYear || '')) ? String(b.readYear) : date.slice(0, 4);
      return y === year;
    }).sort((a,b) => String(a.dateRead || '').localeCompare(String(b.dateRead || '')));
    const rated = books.filter(b => Number(b.rating) > 0);
    const authors = new Set(books.map(b => String(b.author || '').trim()).filter(Boolean));
    const pages = books.reduce((n,b) => n + (Number(b.pages) > 0 ? Number(b.pages) : 0), 0);
    const average = rated.length ? rated.reduce((n,b) => n + Number(b.rating), 0) / rated.length : null;
    const months = Array(12).fill(0);
    books.forEach(b => { const m = Number(String(b.dateRead || '').slice(5,7)); if (m >= 1 && m <= 12) months[m-1]++; });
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
      const src = payload.backup.coverCache?.[b.id] || b.coverUrl || b.cover || b.cover_url || '';
      return '<div style="aspect-ratio:2/3;background:var(--rose);border-radius:7px;overflow:hidden;display:flex;align-items:center;justify-content:center;text-align:center;font:600 12px Georgia;padding:5px">'+
        (/^https:\/\/[^"'<> ]+$/i.test(String(src)) ? '<img src="'+safeText(src)+'" alt="'+safeText(b.title||'Book')+'" style="width:100%;height:100%;object-fit:cover">' : safeText(b.title||'Book'))+'</div>';
    }).join('');
    host.innerHTML = '<div style="border-top:1px solid var(--line);margin-top:18px;padding-top:16px">'+
      '<span class="arc-eyebrow">PRIVATE TEST · NOT PUBLISHED</span><h3>Your '+x.year+' between the pages</h3>'+
      '<p class="arc-help">Read-only preview from your private cloud backup. Only books marked Finished and dated in '+x.year+' are included. Nothing has been sent or shared.</p>'+
      '<div style="display:grid;grid-template-columns:repeat(2,minmax(0,1fr));gap:8px;margin:14px 0">'+
      [[''+x.books.length,'Books finished'],[x.pages.toLocaleString(),'Pages listed'],[x.average===null?'—':x.average.toFixed(1)+'★','Average rating'],[''+x.authors,'Authors']].map(v=>'<div class="arc-panel" style="margin:0;padding:13px"><strong style="font-size:25px">'+v[0]+'</strong><div class="arc-help">'+v[1]+'</div></div>').join('')+'</div>'+
      '<p class="arc-help">'+x.fiveStars+' five-star reads · Page total includes only recorded page counts.</p><h4>Month by month</h4>'+monthRows+
      '<h4 style="margin-top:18px">Your completed books</h4><div style="display:grid;grid-template-columns:repeat(4,minmax(0,1fr));gap:8px">'+(covers||'<p class="arc-help">No completed books found for this year.</p>')+'</div>'+
      '<div class="arc-actions" style="margin-top:16px"><button type="button" id="btpYearMakeImage" '+(x.books.length?'':'disabled')+'>Create share image</button><button type="button" class="secondary" id="btpYearDownload" disabled>Save image</button><button type="button" class="secondary" id="btpYearShare" disabled>Share to apps</button><button type="button" class="secondary" id="btpYearTestEmail" disabled>Email me a test</button></div>'+
      '<div id="btpYearImagePreview" style="margin-top:12px"></div>'+
      '<div class="arc-actions" style="margin-top:10px;flex-wrap:wrap">'+
      ['Instagram','Facebook','Messenger','WhatsApp','Threads','X','TikTok','Snapchat','Pinterest','LinkedIn','Bluesky','Mastodon','Tumblr','Telegram','Reddit','Discord','Signal'].map(p=>'<button type="button" class="secondary" data-btp-year-platform="'+p.toLowerCase()+'">'+p+'</button>').join('')+'</div>'+
      '<p class="arc-help">Use Share to apps to send the actual image. Platform shortcuts open the relevant app/site with a reading-year caption; some platforms require you to attach the saved image yourself.</p>'+
      '<p class="arc-help">The image is created on this device. Share to apps opens the iPhone share sheet, including any compatible social apps installed on your phone.</p></div>';
  }
  async function createYearReviewImage() {
    if (!yearReviewPayload) throw new Error('Load your preview first.');
    const x = yearReviewStats(yearReviewPayload), c = document.createElement('canvas');
    const books=x.books, columns=4, cw=240, ch=250, gap=18, rowStep=300, gridTop=650;
    const rows=Math.ceil(books.length/columns), footerY=gridTop+rows*rowStep+35;
    c.width=1200;c.height=Math.max(1600,footerY+80);const g=c.getContext('2d');
    g.fillStyle='#f6f1e9';g.fillRect(0,0,c.width,c.height);
    g.fillStyle='#292923';g.font='600 28px Georgia';g.fillText('BETWEEN THE PAGES',76,85);
    g.fillStyle='#476b59';g.font='700 76px Georgia';g.fillText(x.year,76,180);
    g.fillStyle='#77766e';g.font='28px Arial';g.fillText('A year of stories worth remembering',76,230);
    const stats=[[String(x.books.length),'BOOKS FINISHED'],[x.pages.toLocaleString(),'PAGES LISTED'],[x.average===null?'—':x.average.toFixed(1)+'★','AVERAGE RATING'],[String(x.authors),'AUTHORS']];
    stats.forEach((v,i)=>{const xx=76+(i%2)*530,yy=280+Math.floor(i/2)*140;g.fillStyle='#fffdf8';g.fillRect(xx,yy,490,110);g.fillStyle='#292923';g.font='700 48px Georgia';g.fillText(v[0],xx+22,yy+55);g.fillStyle='#77766e';g.font='18px Arial';g.fillText(v[1],xx+22,yy+85);});
    g.fillStyle='#292923';g.font='600 30px Georgia';g.fillText('THE BOOKS THAT MADE THE YEAR',76,610);
    for(let i=0;i<books.length;i++){
      const b=books[i],xx=76+(i%columns)*(cw+gap),yy=gridTop+Math.floor(i/columns)*rowStep;
      g.fillStyle='#fffdf8';g.fillRect(xx,yy,cw,ch);
      const src=yearReviewPayload.backup.coverCache?.[b.id]||b.coverUrl||b.cover||b.cover_url||'';
      if(/^https:\/\/[^"'<> ]+$/i.test(String(src))){
        try{const im=new Image();im.crossOrigin='anonymous';await new Promise((ok,no)=>{im.onload=ok;im.onerror=no;im.src=src;});const scale=Math.max(cw/im.width,ch/im.height),w=im.width*scale,h=im.height*scale;g.drawImage(im,xx+(cw-w)/2,yy+(ch-h)/2,w,h);continue;}catch(_){}
      }
      g.fillStyle=['#e5eee7','#f2e5df','#eee5d5'][i%3];g.fillRect(xx+5,yy+5,cw-10,ch-10);
      g.fillStyle='#292923';g.font='600 22px Georgia';
      const words=String(b.title||'Book').split(/\s+/);let line='',lines=[];
      words.forEach(w=>{const next=line?line+' '+w:w;if(g.measureText(next).width>190&&line){lines.push(line);line=w;}else line=next;});
      if(line)lines.push(line);lines.slice(0,5).forEach((v,n)=>g.fillText(v,xx+22,yy+130+n*30));
      g.fillStyle='#77766e';g.font='16px Arial';g.fillText(String(b.author||'').slice(0,28),xx+22,yy+285);
    }
    g.fillStyle='#476b59';g.font='600 22px Georgia';g.fillText('Stories stay with us.',76,footerY);
    yearReviewBlob=await new Promise(resolve=>c.toBlob(resolve,'image/png'));
    if(!yearReviewBlob)throw new Error('Could not create the share image.');
    yearReviewUrl=URL.createObjectURL(yearReviewBlob);
    $('btpYearImagePreview').innerHTML='<img src="'+yearReviewUrl+'" alt="Your '+x.year+' Year in Review share image" style="display:block;width:100%;max-width:520px;border-radius:14px;border:1px solid var(--line)">';
    $('btpYearDownload').disabled=false;$('btpYearShare').disabled=false;$('btpYearTestEmail').disabled=false;
  }
  function openYearReviewPlatform(platform) {
    if (!yearReviewPayload) return;
    if (!yearReviewUrl) { alert('Create your share image first.'); return; }
    const x=yearReviewStats(yearReviewPayload);
    const caption=encodeURIComponent('My '+x.year+' between the pages: '+x.books.length+' books finished and '+x.pages.toLocaleString()+' pages listed. 📚');
    const site=encodeURIComponent(window.location.origin);
    const urls={
      whatsapp:'https://wa.me/?text='+caption,
      facebook:'https://www.facebook.com/sharer/sharer.php?u='+site,
      threads:'https://www.threads.net/intent/post?text='+caption,
      x:'https://twitter.com/intent/tweet?text='+caption,
      pinterest:'https://www.pinterest.com/pin/create/button/?url='+site+'&description='+caption,
      linkedin:'https://www.linkedin.com/sharing/share-offsite/?url='+site,
      bluesky:'https://bsky.app/intent/compose?text='+caption,
      telegram:'https://t.me/share/url?url='+site+'&text='+caption,
      reddit:'https://www.reddit.com/submit?url='+site+'&title='+caption,
      instagram:'https://www.instagram.com/',
      tiktok:'https://www.tiktok.com/',
      snapchat:'https://www.snapchat.com/',
      messenger:'https://www.messenger.com/',
      mastodon:'https://mastodon.social/share?text='+caption,
      tumblr:'https://www.tumblr.com/widgets/share/tool?canonicalUrl='+site+'&caption='+caption,
      discord:'https://discord.com/channels/@me',
      signal:'https://signal.me/'
    };
    if (platform==='instagram'||platform==='tiktok') downloadYearReviewImage();
    if (urls[platform]) window.open(urls[platform], '_blank', 'noopener,noreferrer');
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

  async function sendYearReviewTestEmail() {
    if (!yearReviewPayload || !yearReviewBlob) {
      alert('Create the share image first.');
      return;
    }
    if (!confirm('Send a private TEST email with this preview image to the email address on your signed-in BTP account? No one else will receive it.')) return;
    const button = $('btpYearTestEmail'), status = $('btpYearReviewStatus');
    if (button) button.disabled = true;
    if (status) status.textContent = 'Preparing your private test email…';
    try {
      const current = await session();
      if (!current?.access_token) throw new Error('Please sign in again before sending the test email.');
      if (yearReviewBlob.size > 2.5 * 1024 * 1024) throw new Error('The share image is too large to embed in this test email. Save and share it from the app instead.');
      const bytes = new Uint8Array(await yearReviewBlob.arrayBuffer());
      let binary = '';
      for (let i = 0; i < bytes.length; i += 0x8000) {
        binary += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
      }
      const imageBase64 = btoa(binary);
      const stats = yearReviewStats(yearReviewPayload);
      const response = await fetch(EMAIL_URL + '/year-review/test-email', {
        method: 'POST',
        headers: {
          'Authorization': 'Bearer ' + current.access_token,
          'Content-Type': 'application/json'
        },
        body: JSON.stringify({
          year: Number(yearReviewPayload.year || 2026),
          books: stats.books.length,
          pages: stats.pages,
          average: stats.average,
          fiveStars: stats.fiveStars,
          imageBase64
        })
      });
      const result = await response.json().catch(() => ({}));
      if (!response.ok) throw new Error(result.error || 'The test email could not be sent (' + response.status + ').');
      if (status) status.textContent = 'Private test email sent to your signed-in account address. Resend ID: ' + (result.id || 'accepted') + '.';
    } catch (error) {
      if (status) status.textContent = error.message || 'Could not send the test email.';
      alert(error.message || 'Could not send the test email.');
    } finally {
      if (button) button.disabled = false;
    }
  }

  async function loadYearReviewPreview() {
    const status=$('btpYearReviewStatus'),button=$('btpYearReviewLoad');
    if(!authUser){if(status)status.textContent='Sign in to your BTP account first.';return;}
    if(button)button.disabled=true;if(status)status.textContent='Securely reading your latest cloud backup…';
    try{const payload=await getYearReviewPreview(2026);renderYearReview(payload);if(status)status.textContent='Preview loaded from your private cloud backup. Generated '+new Date(payload.generatedAt).toLocaleString()+'.';}
    catch(e){if(status)status.textContent=e.message||'Could not load the preview.';}
    finally{if(button)button.disabled=false;}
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
      <section class="arc-panel" id="btpYearReviewPanel">
        <h3>2026 Year in Review · Private test</h3>
        <p>Preview your year using the latest cloud backup. This read-only test sends no email and publishes nothing.</p>
        <button type="button" id="btpYearReviewLoad">Load my 2026 preview</button>
        <p class="arc-help" id="btpYearReviewStatus" role="status" aria-live="polite">Your backup is only read after you press the button.</p>
        <div id="btpYearReviewResult"></div>
      </section>`;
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
        btpYearTestEmail: sendYearReviewTestEmail
      };
      if (actions[id]) actions[id]();
      const platform = event.target?.dataset?.btpYearPlatform;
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
