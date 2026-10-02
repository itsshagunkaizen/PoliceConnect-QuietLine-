const API_BASE = window.POLICECONNECT_API_BASE || '/api';

const form = document.getElementById('login-form');
const usernameInput = document.getElementById('username');
const passwordInput = document.getElementById('password');
const loginButton = document.getElementById('login-button');
const loginError = document.getElementById('login-error');

function showError(message) {
  loginError.textContent = message;
  loginError.classList.add('is-visible');
}

function clearError() {
  loginError.textContent = '';
  loginError.classList.remove('is-visible');
}

form.addEventListener('submit', async (event) => {
  event.preventDefault();

  clearError();

  const username = usernameInput.value.trim();
  const password = passwordInput.value;

  if (!username || !password) {
    showError('Username and password are required.');
    return;
  }

  loginButton.disabled = true;
  loginButton.textContent = 'Signing in...';

  try {
    const response = await fetch(`${API_BASE}/officer/login`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json'
      },
      body: JSON.stringify({
       username: username,
    password: password
      })
    });

    let data = null;

    try {
      data = await response.json();
    } catch {
      data = null;
    }

    if (!response.ok) {
  console.error('Officer login response:', data);

  throw new Error(
    data?.error?.message ||
    data?.message ||
    `Officer sign-in failed (${response.status}).`
  );
}

    if (!data?.accessToken || !data?.officer) {
      throw new Error('The server returned an incomplete sign-in response.');
    }

    sessionStorage.setItem(
      'policeconnect_officer_token',
      data.accessToken
    );

    sessionStorage.setItem(
      'policeconnect_officer_profile',
      JSON.stringify(data.officer)
    );

    window.location.href = '/officer.html';

  } catch (error) {
    showError(error.message);
  } finally {
    loginButton.disabled = false;
    loginButton.textContent = 'Sign in';
  }
});