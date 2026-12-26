(() => {
  const API_URL = (window.TWIGGY_CONFIG && window.TWIGGY_CONFIG.apiUrl) || 'http://localhost:3000/api';
  const GENIE_URL = window.location.protocol === 'file:'
    ? 'http://localhost:3002'
    : window.location.origin;
  const genieUrl = path => new URL(path, GENIE_URL).toString();
  const $ = selector => document.querySelector(selector);

  const authPanel = $('#authPanel');
  const chatApp = $('#chatApp');
  const loginForm = $('#loginForm');
  const signupForm = $('#signupForm');
  const authError = $('#authError');
  const messages = $('#messages');
  const toolTrace = $('#toolTrace');
  const cartItems = $('#cartItems');
  const cartCount = $('#cartCount');
  const cartTotal = $('#cartTotal');
  const previewInfo = $('#previewInfo');
  const chatForm = $('#chatForm');
  const messageInput = $('#messageInput');
  const sendButton = $('#sendButton');
  const chatStatus = $('#chatStatus');

  let bearerToken = null;
  let sessionId = null;
  let currentProfile = null;
  let orderTrackingController = null;
  let tracePlaceholder = true;

  async function requestJson(url, options = {}) {
    const response = await fetch(url, options);
    const result = response.status === 204 ? null : await response.json();
    if (!response.ok) throw new Error((result && result.error) || `Request failed (${response.status})`);
    return result;
  }

  function setAuthTab(tab) {
    const showLogin = tab === 'login';
    loginForm.hidden = !showLogin;
    signupForm.hidden = showLogin;
    $('#loginTab').classList.toggle('selected', showLogin);
    $('#signupTab').classList.toggle('selected', !showLogin);
    $('#loginTab').setAttribute('aria-selected', String(showLogin));
    $('#signupTab').setAttribute('aria-selected', String(!showLogin));
    authError.hidden = true;
  }

  function addMessage(role, text) {
    const wrapper = document.createElement('article');
    wrapper.className = `message ${role}-message`;
    const label = document.createElement('div');
    label.className = 'message-label';
    label.textContent = role === 'user' ? 'YOU' : 'GENIE';
    const body = document.createElement('div');
    body.className = 'message-body';
    body.textContent = text || '';
    wrapper.append(label, body);
    messages.appendChild(wrapper);
    messages.scrollTop = messages.scrollHeight;
    return body;
  }

  function showAuthError(message) {
    authError.textContent = message;
    authError.hidden = false;
  }

  async function startSession(token) {
    if (orderTrackingController) {
      orderTrackingController.abort();
      orderTrackingController = null;
    }
    const result = await requestJson(genieUrl('/api/session'), {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${token}`,
        'Content-Type': 'application/json',
      },
      body: '{}',
    });
    bearerToken = token;
    sessionId = result.session_id;
    currentProfile = result.profile;
    authPanel.hidden = true;
    chatApp.hidden = false;
    $('#accountBar').hidden = false;
    $('#profileSummary').textContent = `${currentProfile.diet} · ${currentProfile.city}`;
    messages.replaceChildren();
    toolTrace.replaceChildren();
    tracePlaceholder = false;
    renderCart(result.cart);
    addMessage('genie', `Hi! I’ll respect your ${currentProfile.diet} diet and listed allergies. What would you like to eat?`);
    chatStatus.textContent = '';
  }

  async function submitLogin(event) {
    event.preventDefault();
    authError.hidden = true;
    const values = Object.fromEntries(new FormData(loginForm));
    try {
      const result = await requestJson(`${API_URL}/auth/login`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(values),
      });
      await startSession(result.token);
    } catch (error) {
      showAuthError(error.message);
    }
  }

  async function submitSignup(event) {
    event.preventDefault();
    authError.hidden = true;
    const form = new FormData(signupForm);
    const lat = String(form.get('lat') || '').trim();
    const lng = String(form.get('lng') || '').trim();
    if (Boolean(lat) !== Boolean(lng)) {
      showAuthError('Enter both latitude and longitude, or leave both blank.');
      return;
    }

    const profile = {
      email: form.get('email'),
      password: form.get('password'),
      diet: form.get('diet'),
      allergens: String(form.get('allergens') || '').split(',').map(item => item.trim()).filter(Boolean),
      city: form.get('city'),
      address: form.get('address'),
      budget: Number(form.get('budget')),
    };
    if (lat && lng) {
      profile.lat = Number(lat);
      profile.lng = Number(lng);
    }

    try {
      const result = await requestJson(`${API_URL}/auth/signup`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(profile),
      });
      await startSession(result.token);
    } catch (error) {
      if (error.message === 'Email already exists') {
        $('#loginForm').elements.namedItem('email').value = String(profile.email || '');
        setAuthTab('login');
        showAuthError('An account with this email already exists. Sign in to continue.');
        return;
      }
      showAuthError(error.message);
    }
  }

  function renderCart(cart) {
    const items = Array.isArray(cart && cart.items) ? cart.items : [];
    cartCount.textContent = String(items.reduce((sum, item) => sum + (Number(item.quantity) || 0), 0));
    cartItems.replaceChildren();
    if (items.length === 0) {
      const empty = document.createElement('p');
      empty.className = 'muted';
      empty.textContent = 'Your cart is empty.';
      cartItems.appendChild(empty);
      cartTotal.hidden = true;
    } else {
      for (const item of items) {
        const row = document.createElement('div');
        row.className = 'cart-row';
        const label = document.createElement('span');
        label.textContent = `${item.quantity} × ${item.name}`;
        const price = document.createElement('strong');
        price.textContent = `₹${Number(item.price) * Number(item.quantity)}`;
        row.append(label, price);
        cartItems.appendChild(row);
      }
      const total = cart.total ?? cart.subtotal;
      cartTotal.hidden = !Number.isFinite(Number(total));
      cartTotal.querySelector('strong').textContent = `₹${total}`;
    }

    if (cart && cart.confirmation_id) {
      previewInfo.hidden = false;
      previewInfo.textContent = `Preview ready · ₹${cart.total} · ${cart.eta_minutes} min ETA. Reply “yes” to confirm.`;
      if (cart.requires_confirmation) {
        previewInfo.textContent += ' This total is over ₹2,000 and needs explicit confirmation.';
      }
    } else {
      previewInfo.hidden = true;
      previewInfo.textContent = '';
    }
  }

  function addTraceCall(detail) {
    if (tracePlaceholder) {
      toolTrace.replaceChildren();
      tracePlaceholder = false;
    }
    const entry = document.createElement('details');
    entry.className = 'trace-entry';
    const summary = document.createElement('summary');
    summary.textContent = `${detail.automatic ? '↳ ' : ''}${detail.name}`;
    const args = document.createElement('pre');
    args.textContent = JSON.stringify(detail.arguments || {}, null, 2);
    const result = document.createElement('pre');
    result.className = 'trace-result muted';
    result.textContent = 'Waiting for result…';
    entry.append(summary, args, result);
    toolTrace.appendChild(entry);
    toolTrace.scrollTop = toolTrace.scrollHeight;
    return { name: detail.name, entry, result };
  }

  function addTraceResult(detail) {
    const entries = [...toolTrace.querySelectorAll('.trace-entry')];
    const entry = entries.reverse().find(item => item.querySelector('summary').textContent.includes(detail.name));
    if (!entry) return;
    const result = entry.querySelector('.trace-result');
    result.textContent = JSON.stringify(detail.result, null, 2);
    result.classList.toggle('trace-error', Boolean(detail.isError || detail.result?.error));
  }

  function handleSseEvent(eventName, data, assistantBody) {
    if (eventName === 'text_delta') {
      assistantBody.textContent += data.text || '';
      messages.scrollTop = messages.scrollHeight;
    } else if (eventName === 'tool_call') {
      addTraceCall(data);
    } else if (eventName === 'tool_result') {
      addTraceResult(data);
      if (data.name === 'place_order' && !data.isError && data.result?.action?.order_id) {
        trackOrder(data.result.action.order_id);
      }
    } else if (eventName === 'cart') {
      renderCart(data);
    } else if (eventName === 'error') {
      assistantBody.textContent = data.error || 'Genie could not complete that request.';
      chatStatus.textContent = 'The request did not complete.';
    } else if (eventName === 'done') {
      chatStatus.textContent = '';
    }
  }

  async function trackOrder(orderId) {
    if (orderTrackingController) orderTrackingController.abort();
    const controller = new AbortController();
    orderTrackingController = controller;
    let reconnect = false;

    try {
      const response = await fetch(
        genieUrl(`/api/orders/${encodeURIComponent(orderId)}/stream?session_id=${encodeURIComponent(sessionId)}`),
        {
          headers: { Authorization: `Bearer ${bearerToken}`, Accept: 'text/event-stream' },
          signal: controller.signal,
        }
      );
      if (!response.ok) {
        const error = await response.json();
        throw new Error(error.error || `Order tracking failed (${response.status})`);
      }

      const reader = response.body.getReader();
      const decoder = new TextDecoder();
      let buffer = '';
      while (true) {
        const { value, done } = await reader.read();
        if (done) break;
        buffer += decoder.decode(value, { stream: true });
        let boundary;
        while ((boundary = buffer.indexOf('\n\n')) !== -1) {
          const frame = buffer.slice(0, boundary);
          buffer = buffer.slice(boundary + 2);
          let eventName = 'message';
          let dataText = '';
          for (const line of frame.split(/\r?\n/)) {
            if (line.startsWith('event:')) eventName = line.slice(6).trim();
            if (line.startsWith('data:')) dataText += line.slice(5).trim();
          }
          if (!dataText) continue;
          const data = JSON.parse(dataText);
          if (eventName === 'order_status') {
            const status = String(data.status || '').toLowerCase().replace(/_/g, ' ');
            addMessage('genie', `Order update: ${status}.`);
          } else if (eventName === 'error') {
            addMessage('genie', data.error || 'Order tracking stopped unexpectedly.');
          } else if (eventName === 'tracking_timeout') {
            reconnect = true;
          }
        }
      }
      if (reconnect && !controller.signal.aborted) {
        await new Promise(resolve => setTimeout(resolve, 500));
        if (!controller.signal.aborted) return trackOrder(orderId);
      }
    } catch (error) {
      if (error.name !== 'AbortError') {
        addMessage('genie', error.message);
      }
    } finally {
      if (orderTrackingController === controller) orderTrackingController = null;
    }
  }

  async function sendMessage(message) {
    addMessage('user', message);
    const assistantBody = addMessage('genie', '');
    sendButton.disabled = true;
    chatStatus.textContent = 'Genie is thinking…';

    try {
      const response = await fetch(genieUrl('/api/chat'), {
        method: 'POST',
        headers: {
          Authorization: `Bearer ${bearerToken}`,
          'Content-Type': 'application/json',
          Accept: 'text/event-stream',
        },
        body: JSON.stringify({ session_id: sessionId, message }),
      });
      if (!response.ok) {
        const error = await response.json();
        throw new Error(error.error || `Chat failed (${response.status})`);
      }
      const reader = response.body.getReader();
      const decoder = new TextDecoder();
      let buffer = '';
      while (true) {
        const { value, done } = await reader.read();
        if (done) break;
        buffer += decoder.decode(value, { stream: true });
        let boundary;
        while ((boundary = buffer.indexOf('\n\n')) !== -1) {
          const frame = buffer.slice(0, boundary);
          buffer = buffer.slice(boundary + 2);
          let eventName = 'message';
          let dataText = '';
          for (const line of frame.split(/\r?\n/)) {
            if (line.startsWith('event:')) eventName = line.slice(6).trim();
            if (line.startsWith('data:')) dataText += line.slice(5).trim();
          }
          if (dataText) handleSseEvent(eventName, JSON.parse(dataText), assistantBody);
        }
      }
      if (!assistantBody.textContent.trim()) assistantBody.textContent = 'I’m ready for your next instruction.';
    } catch (error) {
      assistantBody.textContent = error.message;
      chatStatus.textContent = 'Could not reach Genie. Check that the agent and MCP servers are running.';
    } finally {
      sendButton.disabled = false;
      messageInput.focus();
    }
  }

  async function closeCurrentSession() {
    if (orderTrackingController) {
      orderTrackingController.abort();
      orderTrackingController = null;
    }
    if (sessionId && bearerToken) {
      await fetch(genieUrl(`/api/session/${encodeURIComponent(sessionId)}`), {
        method: 'DELETE',
        headers: { Authorization: `Bearer ${bearerToken}` },
      }).catch(() => {});
    }
    sessionId = null;
  }

  async function resetChat() {
    await closeCurrentSession();
    if (bearerToken) await startSession(bearerToken);
  }

  async function signOut() {
    await closeCurrentSession();
    bearerToken = null;
    sessionId = null;
    currentProfile = null;
    chatApp.hidden = true;
    $('#accountBar').hidden = true;
    authPanel.hidden = false;
    loginForm.reset();
    signupForm.reset();
    setAuthTab('login');
  }

  $('#loginTab').addEventListener('click', () => setAuthTab('login'));
  $('#signupTab').addEventListener('click', () => setAuthTab('signup'));
  loginForm.addEventListener('submit', submitLogin);
  signupForm.addEventListener('submit', submitSignup);
  $('#logoutButton').addEventListener('click', signOut);
  $('#newChatButton').addEventListener('click', resetChat);
  chatForm.addEventListener('submit', event => {
    event.preventDefault();
    const message = messageInput.value.trim();
    if (!message || sendButton.disabled) return;
    messageInput.value = '';
    sendMessage(message);
  });
  messageInput.addEventListener('keydown', event => {
    if (event.key === 'Enter' && !event.shiftKey) {
      event.preventDefault();
      chatForm.requestSubmit();
    }
  });
})();
