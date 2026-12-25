// Passkey (WebAuthn) sign-in and enrollment. Progressive enhancement: without
// JS the password/TOTP flows still work; passkeys need a supported browser.

function b64urlToBuffer(value) {
  const base64 = value.replace(/-/g, '+').replace(/_/g, '/');
  const padded = base64 + '='.repeat((4 - (base64.length % 4)) % 4);
  const binary = atob(padded);
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i++) bytes[i] = binary.charCodeAt(i);
  return bytes.buffer;
}

function bufferToB64url(value) {
  const bytes = new Uint8Array(value);
  let binary = '';
  for (const byte of bytes) binary += String.fromCharCode(byte);
  return btoa(binary).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}

function setPasskeyStatus(element, message, isError) {
  if (element === null) return;
  element.textContent = message;
  element.classList.toggle('admin-field-hint--error', isError === true);
}

async function postForm(url, fields) {
  return fetch(url, {
    method: 'POST',
    credentials: 'same-origin',
    headers: { 'content-type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams(fields),
  });
}

async function readJson(response) {
  let data = null;
  try {
    data = await response.json();
  } catch {
    // Fall through to the generic error below.
  }
  if (!response.ok) {
    const message = data !== null && typeof data.error === 'string' ? data.error : 'Request failed.';
    throw new Error(message);
  }
  return data;
}

function passkeySupported() {
  return typeof window.PublicKeyCredential === 'function' && typeof navigator.credentials === 'object';
}

document.addEventListener('click', async (event) => {
  if (!(event.target instanceof Element)) return;
  const loginButton = event.target.closest('[data-passkey-login]');
  if (loginButton !== null) {
    const status = document.querySelector('[data-passkey-status]');
    if (!passkeySupported()) {
      setPasskeyStatus(status, 'Passkeys are not supported in this browser.', true);
      return;
    }
    loginButton.disabled = true;
    try {
      setPasskeyStatus(status, 'Waiting for your passkey…', false);
      const options = await readJson(
        await postForm('/login/passkey/options', { csrf: loginButton.dataset.csrf }),
      );
      const credential = await navigator.credentials.get({
        publicKey: {
          challenge: b64urlToBuffer(options.challenge),
          rpId: options.rpId,
          timeout: options.timeout,
          userVerification: options.userVerification,
          allowCredentials: [],
        },
      });
      if (credential === null) throw new Error('No passkey was selected.');
      const response = credential.response;
      const result = await readJson(
        await postForm('/login/passkey/verify', {
          csrf: loginButton.dataset.csrf,
          credentialId: bufferToB64url(credential.rawId),
          clientDataJSON: bufferToB64url(response.clientDataJSON),
          authenticatorData: bufferToB64url(response.authenticatorData),
          signature: bufferToB64url(response.signature),
        }),
      );
      window.location.href = typeof result.redirect === 'string' ? result.redirect : '/admin';
    } catch (error) {
      setPasskeyStatus(
        status,
        error instanceof Error ? error.message : 'Passkey sign-in failed.',
        true,
      );
      loginButton.disabled = false;
    }
    return;
  }

  const registerButton = event.target.closest('[data-passkey-register]');
  if (registerButton === null) return;
  const status = document.querySelector('[data-passkey-status]');
  if (!passkeySupported()) {
    setPasskeyStatus(status, 'Passkeys are not supported in this browser.', true);
    return;
  }
  registerButton.disabled = true;
  try {
    setPasskeyStatus(status, 'Waiting for your authenticator…', false);
    const labelInput = document.querySelector('input[name="passkeyLabel"]');
    const label = labelInput !== null && labelInput.value.trim().length > 0 ? labelInput.value.trim() : 'Passkey';
    const passwordInput = document.querySelector('input[name="passkeyCurrentPassword"]');
    const currentPassword = passwordInput !== null ? passwordInput.value : '';
    if (currentPassword.length === 0) {
      throw new Error('Enter your current password first.');
    }
    const options = await readJson(
      await postForm('/admin/passkeys/options', {
        csrf: registerButton.dataset.csrf,
        currentPassword,
      }),
    );
    const credential = await navigator.credentials.create({
      publicKey: {
        challenge: b64urlToBuffer(options.challenge),
        rp: options.rp,
        user: {
          id: b64urlToBuffer(options.user.id),
          name: options.user.name,
          displayName: options.user.displayName,
        },
        pubKeyCredParams: options.pubKeyCredParams,
        timeout: options.timeout,
        attestation: options.attestation,
        authenticatorSelection: options.authenticatorSelection,
        excludeCredentials: (options.excludeCredentials ?? []).map((entry) => ({
          type: entry.type,
          id: b64urlToBuffer(entry.id),
        })),
      },
    });
    if (credential === null) throw new Error('Passkey creation was cancelled.');
    const response = credential.response;
    const result = await readJson(
      await postForm('/admin/passkeys', {
        csrf: registerButton.dataset.csrf,
        label,
        clientDataJSON: bufferToB64url(response.clientDataJSON),
        attestationObject: bufferToB64url(response.attestationObject),
      }),
    );
    window.location.href =
      typeof result.redirect === 'string' ? result.redirect : '/admin?ok=1#security';
  } catch (error) {
    setPasskeyStatus(
      status,
      error instanceof Error ? error.message : 'Passkey setup failed.',
      true,
    );
    registerButton.disabled = false;
  }
});
