// *project*\frontend\js\admin.js - Логика админ-панели для управления пользователями и кампаниями


let isRefreshing = false;
let failedQueue = [];
let userData = updateUserData(getToken());
// Базовый URL API (измените на production URL или используйте .env)
const API_URL = "http://localhost:3000"; // Порт бэкенда (Express сервер)

function updateUserData(token) {
  if (!token) {
    console.warn('No token found');
    return null;
  }
  try {       // Распарсить JWT токен
    const payload = JSON.parse(atob(token.split('.')[1]));
    console.log('Admin.js userData token payload:', payload); // debug

    // Проверяем наличие необходимых полей
    if (!payload.id || typeof payload.id !== 'number' || isNaN(payload.id)) {
      console.error('Invalid token: malformed user ID', payload);
      localStorage.removeItem('token'); // Очищаем невалидный токен
      return null;
    }
    if (!payload.username || !payload.email) {
      console.error('Invalid token: missing required fields', payload);
      localStorage.removeItem('token');
      return null;
    }

    return {
      id: payload.id,                 // Изменено: используем id из токена
      user_id: payload.id,            // Дублируем для совместимости
      username: payload.username,
      email: payload.email,
      is_admin: payload.is_admin,     // Уже boolean из токена
      is_moderator: payload.is_moderator  // Уже boolean из токена
    };
  } catch (e) {
    console.error('Error parsing token:', e);
    localStorage.removeItem('token'); // Убираем предположительно битый токен
    return null;
  }
}
function getToken() {
  return localStorage.getItem("token");
}
function getRefreshToken() {
  return localStorage.getItem("refreshToken");
}

// Добавляем функцию проверки авторизации
function checkAuth() {
  if (!userData || !userData.id) {
    showNotification('Session expired. Please login again.', 'error');
    setTimeout(() => {
      window.location.href = 'login.html';
    }, 2000);
    return false;
  }
  return true;
}

function processQueue(error, token = null) { // Функция для обработки очереди после обновления токена
  failedQueue.forEach(prom => { // Для каждого промиса в очереди:
    if (error) {
      prom.reject(error); //   Если error - reject(error)
    } else {
      prom.resolve(token); //   Иначе - resolve(token)
    }
  });
  failedQueue = []; // Очистить очередь
}

/** Универсальная функция для выполнения fetch-запросов с обработкой ошибок
 * Выполняет fetch-запрос к API с авторизацией и обработкой ошибок.
 * @param {string} url - Относительный URL (например, '/api/campaigns')
 * @param {object} options - Опции fetch (method, headers, body)
 * @returns {Promise<object>} - JSON-ответ или throws error
 */
async function apiFetch (url, option = {}) {
const token = getToken();                // 1. Получить текущий токен
  if (!token && url !== '/api/login') {
    console.error('No token available for authenticated request');
    showNotification('Session expired. Please login again.', 'error');
    setTimeout(() => {
      window.location.href = 'login.html';
    }, 2000);
    throw new Error('No authentication token');
  }
  const headers = {
    "Content-Type": "application/json",
    ...(token && { Authorization: `Bearer ${token}` }),
  };

  try {                                   // 2. Сделать запрос с текущим токеном
    console.log(`Fetching: ${API_URL}${url}`); // debug
    if (url.includes('/campaigns') && (!userData || !userData.id)) { // Проверяем userData перед запросом
      console.error('User data not available for campaigns request', userData);
      throw new Error('User not authenticated');
    }

    const response = await fetch(`${API_URL}${url}`, {
      ...options,
      headers: { ...headers, ...options.headers },
    });

    if (response.status === 401) {                                          //  3. Если response.status === 401:
      if (isRefreshing) {                                                 //  a. Если уже идёт обновление (isRefreshing === true):
        return new Promise((resolve, reject) => {       //  - Создать новый Promise
          failedQueue.push({ resolve, reject });      //    - Добавить его resolve/reject в failedQueue
        }).then(token => {
          return apiFetch(url, options);              //  - Вернуть этот Promise (он разрешится после обновления)
        }).catch(err => {
          throw err;
        });
      } else {                                                            //    b. Если обновление не идёт:
        isRefreshing = true;                                            //       - Установить isRefreshing = true
        let refreshToken = getRefreshToken();
        if (!refreshToken) {
          const error = new Error('No refresh token available');
          processQueue(error, null);
          localStorage.removeItem("token");
          throw error; // Важно выбросить ошибку
        }
        try {
          console.log(`Trying to refresh access token...`);           //       - Попробовать обновить токен:
          const refreshRes = await fetch("http://localhost:3000/api/users/refresh", { // - Сделать запрос на /api/users/refresh
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({ refreshToken })
          });
          if (refreshRes.ok) {
            let data;                                    //  - Если успешно:
            try {
              data = await refreshRes.json();
            } catch {
              console.error('Invalid JSON response:', refreshRes);
              throw new Error('Server returned invalid response');
            }
            localStorage.setItem("token", data.tokens.accessToken); //  * Сохранить новые токены в localStorage
            localStorage.setItem("refreshToken", data.tokens.refreshToken);
            userData = updateUserData(data.tokens.accessToken);     //  * Обновить глобальную переменную userData
            processQueue(null, data.tokens.accessToken);            //  * processQueue(null, data.tokens.accessToken)
            return apiFetch(url, options);                          //  * Повторить оригинальный запрос с новым токеном
          } else {
            const error = new Error('Refresh failed!');             //  - Если неуспешно:
            processQueue(error, null);                              //  * processQueue(error)
            localStorage.removeItem("token");                       //   * Очистить токены
            localStorage.removeItem("refreshToken");
            window.location.href = "login.html";                    //  * Перенаправить на login
          }

        } catch (refreshError) {
          processQueue(refreshError, null);
          throw refreshError;
        } finally {
          isRefreshing = false;
        }
      }
    }
    const responseText = await response.text();
    let responseData;
    try {
      responseData = JSON.parse(responseText);
    } catch {
      console.error('Invalid JSON response:', responseText);
      throw new Error('Server returned invalid response');
    }
    if (!response.ok) {
      console.error(`API Error ${response.status}:`, responseData);

      // Формируем детальное сообщение об ошибке
      let errorMessage = responseData.message || `API request failed: ${response.status}`;

      // Если есть массив ошибок валидации
      if (responseData.error && Array.isArray(responseData.error)) {
        const validationErrors = responseData.error.map(err => {
          if (typeof err === 'object' && err.message) {
            return err.message;
          }
          return String(err);
        });
        errorMessage = validationErrors.join(', ');
      }
      // Если есть объект errors с деталями
      else if (responseData.errors && Array.isArray(responseData.errors)) {
        const validationErrors = responseData.errors.map(err => {
          if (typeof err === 'object') {
            return err.message || err.msg || JSON.stringify(err);
          }
          return String(err);
        });
        errorMessage = validationErrors.join(', ');
      }
      // Если error - строка
      else if (responseData.error && typeof responseData.error === 'string') {
        errorMessage = responseData.error;
      }

      throw new Error(errorMessage);
    }
    return responseData;// 5. Вернуть успешный response
  } catch (error) {
    console.error('Fetch error:', error);
    throw error;
  }





}

// Загрузка списка пользователей
/**
 * Загружает и отображает список пользователей в таблице.
 */
async function loadUsers() {
  try {
    const response = await apiFetch("/api/users/all");
    const tableBody = document.getElementById("usersTableBody");

    if (tableBody) {
      tableBody.innerHTML = "";

      const users = response.data || response; // Поддержка обоих форматов

      if (!Array.isArray(users)) {
        console.error('Expected array of users, got:', typeof users);
        throw new Error('Invalid response format');
      }

      users.forEach((user) => {
        const row = document.createElement("tr");
        const roleButtons = [];

        if (userData && user.id !== userData.id) {
          if (!user.is_admin) {
            roleButtons.push(`<button onclick="promoteUser(${user.id}, 'admin')" class="btn-role btn-make-admin" title="Make Admin">
        <i class="fas fa-user-shield"></i> Make Admin
      </button>`);
          } else {
            roleButtons.push(`<button onclick="revokeRole(${user.id}, 'admin')" class="btn-role btn-revoke-admin" title="Revoke Admin">
        <i class="fas fa-user-minus"></i> Revoke Admin
      </button>`);
          }

          if (!user.is_moderator && !user.is_admin) {
            roleButtons.push(`<button onclick="promoteUser(${user.id}, 'moderator')" class="btn-role btn-make-moderator" title="Make Moderator">
        <i class="fas fa-user-check"></i> Make Moderator
      </button>`);
          } else if (user.is_moderator && !user.is_admin) {
            roleButtons.push(`<button onclick="revokeRole(${user.id}, 'moderator')" class="btn-role btn-revoke-moderator" title="Revoke Moderator">
        <i class="fas fa-user-times"></i> Revoke Moderator
      </button>`);
          }
        }

        row.innerHTML = `
          <td>${user.id}</td>
          <td>${user.username}</td>
          <td>${user.email}</td>
          <td>
            <div class="user-roles">
              ${user.is_admin ? '<span class="badge badge-admin">Admin</span>' : ''}
              ${user.is_moderator && !user.is_admin ? '<span class="badge badge-moderator">Moderator</span>' : ''}
              ${!user.is_admin && !user.is_moderator ? '<span class="badge badge-user">User</span>' : ''}
            </div>
          </td>
          <td class="action-buttons">
            <button onclick="editUser(${user.id})" class="btn-action btn-edit">
              <i class="fas fa-edit"></i> Edit
            </button>
            <button onclick="deleteUser(${user.id})" class="btn-action btn-delete">
              <i class="fas fa-trash"></i> Delete
            </button>
            ${roleButtons.join(' ')}
          </td>
        `;
        tableBody.appendChild(row);
      });

      if (response.pagination) {
        console.log('Pagination info:', response.pagination); // debug todo
        // Здесь можно добавить отображение пагинации
      }
    } else {
      console.warn(
        "Element not found: usersTableBody. Users loaded but not displayed."
      );
    }
  } catch (error) {
    console.error("Error loading users:", error);
    showNotification("Failed to load users. Check console for details.", 'error');
  }
}

window.editUser = editUser;
window.deleteUser = deleteUser;
window.promoteUser = promoteUser;
window.revokeRole = revokeRole;

// Редактирование пользователя
/**
 * Открывает модальное окно для редактирования пользователя и загружает данные.
 * @param {number} id - ID пользователя
 */
async function editUser(id) {
  try {
    const response = await apiFetch(`/api/users/${id}`);
    const user = response.data || response;

    // console.log('Loaded user data:', user); // debug

    const modal = document.getElementById("editUserModal");
    if (modal) {
      // Заполняем модальную форму (предполагается наличие модалки в HTML)
      const editUserId = document.getElementById("editUserId");
      const editUsername = document.getElementById("editUsername");
      const editEmail = document.getElementById("editEmail");
      const editIsAdmin = document.getElementById("editRoleIsAdmin");
      const editIsModerator = document.getElementById("editRoleIsModerator");

      if (editUserId && editUsername && editEmail && editIsAdmin && editIsModerator) {
        editUserId.value = user.id;
        editUsername.value = user.username;
        editEmail.value = user.email;
        editIsAdmin.checked = user.is_admin === 1;
        editIsModerator.checked = user.is_moderator === 1;

        // Показываем модалку
        modal.style.display = "block";
      } else {
        console.warn("Form fields not found in editUserModal.");
      }
    } else {
      console.warn("Element not found: editUserModal.");
    }
  } catch (error) {
    console.error("Error loading user for edit:", error);
    alert("Failed to load user data.");
  }
}

// Обработчик сохранения редактирования пользователя
/**
 * Обработчик формы для сохранения изменений пользователя.
 * @param {Event} event - Событие submit формы
 */
async function saveEditUser(event) {
  event.preventDefault();
  const editUserId = document.getElementById("editUserId");
  const editUsername = document.getElementById("editUsername");
  const editEmail = document.getElementById("editEmail");
  const editIsAdmin = document.getElementById("editRoleIsAdmin").checked;
  const editIsModerator = document.getElementById("editRoleIsModerator").checked;

  if (!editUserId || !editUsername || !editEmail) {
    console.warn("Edit user form fields not found.");
    return;
  }

  const id = editUserId.value;
  const username = editUsername.value;
  const email = editEmail.value;
  const is_admin = editIsAdmin;
  const is_moderator = editIsModerator;

  try {
    // console.log(`Sending to fetch:`, { username, email, is_admin, is_moderator }); // debug
    await apiFetch(`/api/users/${id}`, {
      method: "PUT",
      body: JSON.stringify({ username, email, is_admin, is_moderator }),
    });
    alert("User updated successfully");
    const modal = document.getElementById("editUserModal");
    if (modal) modal.style.display = "none";
    loadUsers(); // Перезагрузка списка
  } catch (error) {
    console.error("Error updating user:", error);
    alert("Failed to update user.");
  }
}

// Удаление пользователя
/**
 * Удаляет пользователя после подтверждения.
 * @param {number} id - ID пользователя
 */
async function deleteUser(id) {
  if (confirm("Are you sure you want to delete this user?")) {
    try {
      await apiFetch(`/api/users/${id}`, {
        method: 'DELETE'
      });

      showNotification('User deleted', 'success');
      loadUsers(); // Перезагрузка списка
    } catch (error) {
      console.error("Error deleting user:", error);
      alert("Failed to delete user.");
    }
  }
}

/** promoteUser
 * Назначает роль пользователю (админ/модератор)
 * @param {number} userId - ID пользователя
 * @param {string} role - Роль для назначения ('admin' или 'moderator')
 * @example
 * // Использование при клике на кнопку "Сделать модератором"
 * await promoteUser(123, 'moderator');
 */
async function promoteUser(userId, role) {
  try {
    // Проверяем, что не пытаемся изменить свои права
    if (userData && userData.id === userId) {
      showNotification('Cannot change your own role', 'error');
      return;
    }

    const confirmMessage = role === 'admin'
      ? 'Are you sure you want to make this user an administrator? This action grants full system access.'
      : 'Are you sure you want to make this user a moderator?';

    if (!confirm(confirmMessage)) {
      return;
    }

    const response = await apiFetch(`/api/users/${userId}/promote`, {
      method: 'POST',
      body: JSON.stringify({ role })
    });

    if (response.success) {
      showNotification(`User successfully promoted to ${role}`, 'success');
      await loadUsers(); // Перезагружаем список пользователей
    }
  } catch (error) {
    console.error('Error promoting user:', error);
    showNotification(error.message || 'Failed to promote user', 'error');
  }
}

/** revokeRole
 * Отзывает роль у пользователя
 * @param {number} userId - ID пользователя
 * @param {string} role - Роль для отзыва ('admin' или 'moderator')
 * @example
 * // Использование при клике на кнопку "Отозвать права"
 * await revokeRole(123, 'moderator');
 */
async function revokeRole(userId, role) {
  try {
    // Проверяем, что не пытаемся изменить свои права
    if (userData && userData.id === userId) {
      showNotification('Cannot change your own role', 'error');
      return;
    }

    const confirmMessage = role === 'admin'
      ? 'Are you sure you want to revoke administrator rights from this user?'
      : 'Are you sure you want to revoke moderator rights from this user?';

    if (!confirm(confirmMessage)) {
      return;
    }

    const response = await apiFetch(`/api/users/${userId}/revoke`, {
      method: 'POST',
      body: JSON.stringify({ role })
    });

    if (response.success) {
      showNotification(`${role} role successfully revoked`, 'success');
      await loadUsers(); // Перезагружаем список пользователей
    }
  } catch (error) {
    console.error('Error revoking role:', error);
    showNotification(error.message || 'Failed to revoke role', 'error');
  }
}

// Секция кампаний
/** Менеджер для управления кампаниями
 * @namespace campaignManager
 */
const campaignManager = {
  currentPage: 1,
  itemsPerPage: 20,
  currentCampaignId: null,
  isEditMode: false,
  filters: {
    search: '',
    status: '',
    objective: '',
    budgetMin: null,
    budgetMax: null,
    dateFrom: null,
    dateTo: null,
    includeDeleted: false
  },

  /** init
   * Инициализация менеджера кампаний
   * @example
   * // Вызывается при загрузке страницы
   * campaignManager.init();
   */
  init() {
    console.log('Initializing Campaign Manager');
    this.setupEventListeners();
    this.setDefaultDates();
  },

  /** setupEventListeners
   * Настройка обработчиков событий
   * @private
   */
  setupEventListeners() {
    // Обработчики для фильтров
    const searchInput = document.getElementById('campaignSearch');
    if (searchInput) {
      searchInput.addEventListener('keypress', (e) => {
        if (e.key === 'Enter') {
          this.applyFilters();
        }
      });
    }

    // Enter для бюджетных полей
    ['budgetMin', 'budgetMax'].forEach(id => {
      const element = document.getElementById(id);
      if (element) {
        element.addEventListener('keypress', (e) => {
          if (e.key === 'Enter') {
            this.applyFilters();
          }
        });
      }
    });

    // Изменение даты начала обновляет минимальную дату окончания
    const startDateInput = document.getElementById('campaignStartDate');
    if (startDateInput) {
      startDateInput.addEventListener('change', (e) => {
        const endDateInput = document.getElementById('campaignEndDate');
        if (endDateInput && e.target.value) {
          endDateInput.min = e.target.value;
        }
      });
    }
  },

  /** setDefaultDates
   * Устанавливает даты по умолчанию для формы создания
   * @private
   */
  setDefaultDates() {
    const startDateInput = document.getElementById('campaignStartDate');
    if (startDateInput) {
      const today = new Date().toISOString().split('T')[0];
      startDateInput.min = today;
    }
  },

  /** applyFilters
   * Применяет фильтры и загружает кампании
   * @example
   * // Вызывается при нажатии кнопки Search
   * campaignManager.applyFilters();
   */
  applyFilters() {
    // Собираем значения фильтров
    this.filters = {
      search: document.getElementById('campaignSearch').value,
      status: document.getElementById('campaignStatusFilter').value,
      objective: document.getElementById('campaignObjectiveFilter').value,
      budgetMin: document.getElementById('budgetMin').value || null,
      budgetMax: document.getElementById('budgetMax').value || null,
      dateFrom: document.getElementById('dateFrom').value || null,
      dateTo: document.getElementById('dateTo').value || null,
      includeDeleted: document.getElementById('includeDeleted').checked
    };

    // Сбрасываем на первую страницу при новом поиске
    this.currentPage = 1;
    this.loadCampaigns();
  },

  /** resetFilters
   * Сбрасывает все фильтры
   * @example
   * // Вызывается при нажатии кнопки Reset
   * campaignManager.resetFilters();
   */
  resetFilters() {
    // Очищаем поля фильтров
    document.getElementById('campaignSearch').value = '';
    document.getElementById('campaignStatusFilter').value = '';
    document.getElementById('campaignObjectiveFilter').value = '';
    document.getElementById('budgetMin').value = '';
    document.getElementById('budgetMax').value = '';
    document.getElementById('dateFrom').value = '';
    document.getElementById('dateTo').value = '';
    document.getElementById('includeDeleted').checked = false;

    // Очищаем сохраненные фильтры
    this.filters = {
      search: '',
      status: '',
      objective: '',
      budgetMin: null,
      budgetMax: null,
      dateFrom: null,
      dateTo: null,
      includeDeleted: false
    };

    // Перезагружаем кампании
    this.currentPage = 1;
    this.loadCampaigns();
  },

  /** loadCampaigns
   * Загружает список кампаний с учетом фильтров
   * @param {number} [page=1] - Номер страницы
   * @example
   * // Загрузить первую страницу
   * campaignManager.loadCampaigns();
   * // Загрузить третью страницу
   * campaignManager.loadCampaigns(3);
   */
  async loadCampaigns(page = 1) {
    try {
      this.currentPage = page;

      // Показываем загрузку
      this.showLoading();

      // Собираем параметры запроса
      const params = new URLSearchParams({
        page: page,
        limit: this.itemsPerPage
      });

      // Добавляем фильтры
      Object.entries(this.filters).forEach(([key, value]) => {
        if (value !== null && value !== '' && value !== false) {
          params.append(key === 'includeDeleted' ? 'include_deleted' : key, value);
        }
      });

      // Делаем запрос
      const response = await apiFetch(`/api/campaigns/all?${params}`, {
        method: 'GET'
      });

      if (response.success) {
        this.displayCampaigns(response.data || []);
        this.displayPagination(response.pagination || {});
        this.displayStats(response.stats || {});
      } else {
        showNotification('Error loading campaigns', 'error');
      }
    } catch (error) {
      console.error('Error loading campaigns:', error);
      showNotification('Failed to load campaigns', 'error');
      this.showError('Failed to load campaigns. Please try again.');
    }
  },

  /** loadStats
   * Загружает общую статистику кампаний
   * @example
   * // Загружается автоматически при инициализации
   * campaignManager.loadStats();
   */
  async loadStats() {
    try {
      const response = await apiFetch('/api/campaigns/all?limit=0', {
        method: 'GET'
      });

      if (response.success && response.stats) {
        this.displayStats(response.stats);
      }
    } catch (error) {
      console.error('Error loading stats:', error);
      // Не показываем ошибку пользователю, просто оставляем спиннеры
    }
  },

  /** displayStats
   * Отображает статистику кампаний
   * @param {Object} stats - Объект со статистикой
   * @private
   */
  displayStats(stats) {
    const elements = {
      statTotal: stats.total || 0,
      statActive: stats.active_campaigns || 0,
      statBudget: `$${this.formatCurrency(stats.total_budget || 0)}`,
      statSpent: `$${this.formatCurrency(stats.total_spent || 0)}`,
      statCompletion: `${stats.completion_rate_avg || 0}%`
    };

    Object.entries(elements).forEach(([id, value]) => {
      const element = document.getElementById(id);
      if (element) {
        element.textContent = value;
      }
    });

    // Показываем контейнер со статистикой
    const statsContainer = document.getElementById('campaignStats');
    if (statsContainer) {
      statsContainer.style.display = 'flex';
    }
  },

  /** displayCampaigns
   * Отображает кампании в таблице
   * @param {Array} campaigns - Массив кампаний
   * @private
   */
  displayCampaigns(campaigns) {
    const tbody = document.getElementById('campaignsTableBody');
    if (!tbody) return;

    if (campaigns.length === 0) {
      tbody.innerHTML = `
        <tr>
          <td colspan="10" class="empty">
            <i class="fas fa-inbox"></i>
            <p>No campaigns found</p>
            <button onclick="campaignManager.showCreateModal()" class="btn btn-sm btn-primary">
              Create your first campaign
            </button>
          </td>
        </tr>
      `;
      return;
    }

    tbody.innerHTML = campaigns.map(campaign => `
      <tr>
        <td>${campaign.id}</td>
        <td>
          <div class="campaign-title">
            ${this.escapeHtml(campaign.title)}
            ${campaign.deleted_at ? '<span class="badge badge-deleted">Deleted</span>' : ''}
          </div>
        </td>
        <td>${campaign.owner_name || 'Unknown'}</td>
        <td>
          <span class="status ${this.getStatusClass(campaign.status)}">
            ${this.formatStatus(campaign.status)}
          </span>
        </td>
        <td>${this.formatObjective(campaign.objective || '-')}</td>
        <td>$${this.formatCurrency(campaign.budget_total)}</td>
        <td>$${this.formatCurrency(campaign.budget_spent)}</td>
        <td>
          <div class="date-range">
            ${this.formatDate(campaign.start_date)} - ${this.formatDate(campaign.end_date)}
          </div>
        </td>
        <td>
          <div class="progress-bar">
            <div class="progress-fill" style="width: ${campaign.completion_rate || 0}%"></div>
            <span class="progress-text">${campaign.completion_rate || 0}%</span>
          </div>
        </td>
        <td>
          ${this.generateActionButtons(campaign)}
        </td>
      </tr>
    `).join('');
  },

  /** generateActionButtons
   * Генерирует кнопки действий для кампании
   * @param {Object} campaign - Объект кампании
   * @returns {string} HTML кнопок
   * @private
   */
  generateActionButtons(campaign) {
    const buttons = [];

    // Просмотр всегда доступен
    buttons.push(`
    <button onclick="campaignManager.viewCampaign(${campaign.id})" 
            class="btn btn-sm btn-info" 
            title="View details">
      <i class="fas fa-eye"></i>
    </button>
  `);

    // Редактирование для черновиков и отклоненных
    if (['draft', 'rejected', 'approved'].includes(campaign.status) && !campaign.deleted_at) {
      buttons.push(`
      <button onclick="campaignManager.editCampaign(${campaign.id})" 
              class="btn btn-sm btn-primary" 
              title="Edit">
        <i class="fas fa-edit"></i>
      </button>
    `);
    }

    // НОВОЕ: Кнопка запуска для одобренных кампаний
    if (campaign.status === 'approved' && campaign.approval_status === 'approved') {
      buttons.push(`
      <button onclick="campaignManager.launchCampaign(${campaign.id})" 
              class="btn btn-sm btn-success" 
              title="Launch Campaign">
        <i class="fas fa-rocket"></i>
      </button>
    `);
    }


    // Управление статусом
    if (!campaign.deleted_at) {
      if (campaign.status === 'draft') {
        buttons.push(`
        <button onclick="campaignManager.submitForApproval(${campaign.id})" 
                class="btn btn-sm btn-success" 
                title="Submit for approval">
          <i class="fas fa-paper-plane"></i>
        </button>

        <button onclick="campaignManager.showCreativeManager(${campaign.id})" 
                class="btn btn-sm btn-info"
                title="Manage Creatives">
          <i class="bi bi-images"></i> Creatives
        </button>
      `);
      } else if (campaign.status === 'active') {
        buttons.push(`
        <button onclick="campaignManager.pauseCampaign(${campaign.id})" 
                class="btn btn-sm btn-warning" 
                title="Pause">
          <i class="fas fa-pause"></i>
        </button>
      `);
      } else if (campaign.status === 'paused') {
        buttons.push(`
        <button onclick="campaignManager.resumeCampaign(${campaign.id})" 
                class="btn btn-sm btn-success" 
                title="Resume">
          <i class="fas fa-play"></i>
        </button>
      `);
      }

      // Модерация для pending_approval
      if (campaign.status === 'pending_approval' && (userData.is_admin || userData.is_moderator)) {
        buttons.push(`
        <button onclick="campaignManager.showModerationModal(${campaign.id})" 
                class="btn btn-sm btn-purple" 
                title="Moderate">
          <i class="fas fa-gavel"></i>
        </button>
      `);
      }

      // Удаление
      buttons.push(`
      <button onclick="campaignManager.deleteCampaign(${campaign.id})" 
              class="btn btn-sm btn-danger" 
              title="Delete">
        <i class="fas fa-trash"></i>
      </button>
    `);
    }

    return `<div class="action-buttons">${buttons.join('')}</div>`;
  },

  /** displayPagination
   * Отображает элементы пагинации
   * @param {Object} pagination - Данные пагинации
   * @private
   */
  displayPagination(pagination) {
    const container = document.getElementById('campaignPagination');
    if (!container) return;

    const { page = 1, pages = 1, total = 0 } = pagination;

    if (pages <= 1) {
      container.innerHTML = '';
      return;
    }

    let html = `<div class="pagination-info">Total: ${total} campaigns</div>`;
    html += '<div class="pagination-buttons">';

    // Previous button
    if (page > 1) {
      html += `<button onclick="campaignManager.loadCampaigns(${page - 1})" class="btn btn-sm">
        <i class="fas fa-chevron-left"></i> Previous
      </button>`;
    }

    // Page numbers
    const maxButtons = 5;
    let startPage = Math.max(1, page - Math.floor(maxButtons / 2));
    let endPage = Math.min(pages, startPage + maxButtons - 1);

    if (endPage - startPage < maxButtons - 1) {
      startPage = Math.max(1, endPage - maxButtons + 1);
    }

    if (startPage > 1) {
      html += `<button onclick="campaignManager.loadCampaigns(1)" class="btn btn-sm">1</button>`;
      if (startPage > 2) html += '<span>...</span>';
    }

    for (let i = startPage; i <= endPage; i++) {
      html += `<button onclick="campaignManager.loadCampaigns(${i})" 
                       class="btn btn-sm ${i === page ? 'btn-primary' : ''}">${i}</button>`;
    }

    if (endPage < pages) {
      if (endPage < pages - 1) html += '<span>...</span>';
      html += `<button onclick="campaignManager.loadCampaigns(${pages})" class="btn btn-sm">${pages}</button>`;
    }

    // Next button
    if (page < pages) {
      html += `<button onclick="campaignManager.loadCampaigns(${page + 1})" class="btn btn-sm">
        Next <i class="fas fa-chevron-right"></i>
      </button>`;
    }

    html += '</div>';
    container.innerHTML = html;
  },

  /** showCreateModal
   * Показывает модальное окно создания кампании
   * @example
   * // Вызывается при клике на кнопку "Create Campaign"
   * campaignManager.showCreateModal();
   */
  showCreateModal() {
    this.isEditMode = false;
    this.currentCampaignId = null;

    // Обновляем заголовок
    document.getElementById('campaignModalTitle').textContent = 'Create Campaign';

    // Очищаем форму
    document.getElementById('campaignForm').reset();

    // Устанавливаем значения по умолчанию
    const today = new Date().toISOString().split('T')[0];
    document.getElementById('campaignStartDate').value = today;
    document.getElementById('campaignStartDate').min = today;
    document.getElementById('campaignCurrency').value = 'USD';
    document.getElementById('campaignVisibility').value = 'public';

    // Показываем модальное окно
    document.getElementById('campaignModal').style.display = 'block';
  },

  /** editCampaign
   * Загружает данные кампании для редактирования
   * @param {number} id - ID кампании
   * @example
   * // Вызывается при клике на кнопку редактирования
   * campaignManager.editCampaign(123);
   */
  async editCampaign(id) {
    try {
      const response = await apiFetch(`/api/campaigns/${id}`, {
        method: 'GET'
      });

      if (response.success) {
        const campaign = response.data;
        this.isEditMode = true;
        this.currentCampaignId = id;

        // Обновляем заголовок
        document.getElementById('campaignModalTitle').textContent = 'Edit Campaign';

        // Заполняем форму
        document.getElementById('campaignTitle').value = campaign.title;
        document.getElementById('campaignDescription').value = campaign.description || '';
        document.getElementById('campaignObjective').value = campaign.objective || '';
        document.getElementById('campaignBudget').value = campaign.budget_total;
        document.getElementById('campaignDailyBudget').value = campaign.budget_daily || '';
        document.getElementById('campaignCurrency').value = campaign.currency || 'USD';
        document.getElementById('campaignStartDate').value = campaign.start_date;
        document.getElementById('campaignEndDate').value = campaign.end_date;
        document.getElementById('campaignVisibility').value = campaign.visibility || 'public';
        document.getElementById('campaignLandingUrl').value = campaign.landing_url || '';

        // Заполняем таргетинг с безопасным парсингом
        if (campaign.targeting) {
          const targeting = campaign.targeting;

          // Безопасный парсинг JSON полей
          const parseJsonField = (field, defaultValue) => {
            if (!field) return defaultValue;
            if (typeof field === 'string') {
              try {
                return JSON.parse(field);
              } catch (e) {
                console.warn('Failed to parse field:', field, e);
                return defaultValue;
              }
            }
            return field;
          };

          // Парсим поля
          const tags = parseJsonField(targeting.tags, []);
          const ageRange = parseJsonField(targeting.target_age_range, {});
          const interests = parseJsonField(targeting.target_interests, []);
          const locations = parseJsonField(targeting.target_locations, []);

          // Устанавливаем значения
          if (ageRange.min && ageRange.max) {
            document.getElementById('targetAgeRange').value = `${ageRange.min}-${ageRange.max}`;
          } else {
            document.getElementById('targetAgeRange').value = '';
          }

          document.getElementById('targetGender').value = targeting.target_gender || 'all';

          // Проверяем что интересы и локации - это массивы
          if (Array.isArray(interests)) {
            document.getElementById('targetInterests').value = interests.join(', ');
          } else {
            document.getElementById('targetInterests').value = '';
          }

          if (Array.isArray(locations)) {
            document.getElementById('targetGeo').value = locations.join(', ');
          } else {
            document.getElementById('targetGeo').value = '';
          }

          // ДОБАВЛЕНО: Загружаем теги в поле тегов
          if (Array.isArray(tags) && tags.length > 0) {
            // Если у вас есть простое текстовое поле для тегов
            const tagsInput = document.getElementById('targetTags');
            if (tagsInput) {
              tagsInput.value = tags.join(', ');
            }

            // Если у вас есть визуальное отображение тегов (чипы)
            if (this.loadCampaignTags) {
              this.loadCampaignTags(tags.map(tagName => ({
                name: tagName,
                category: 'other' // или получить категорию из API
              })));
            }
          } else {
            // Очищаем поле тегов если их нет
            const tagsInput = document.getElementById('targetTags');
            if (tagsInput) {
              tagsInput.value = '';
            }
          }

          // Также загружаем primary_tag если он есть
          if (targeting.primary_tag) {
            const primaryTagInput = document.getElementById('primaryTag');
            if (primaryTagInput) {
              primaryTagInput.value = targeting.primary_tag;
            }
          }
        } else {
          // Очищаем поля таргетинга если данных нет
          document.getElementById('targetAgeRange').value = '';
          document.getElementById('targetGender').value = 'all';
          document.getElementById('targetInterests').value = '';
          document.getElementById('targetGeo').value = '';

          const tagsInput = document.getElementById('targetTags');
          if (tagsInput) {
            tagsInput.value = '';
          }
        }

        // Показываем модальное окно
        document.getElementById('campaignModal').style.display = 'block';
      }
    } catch (error) {
      console.error('Error loading campaign:', error);
      showNotification('Error loading campaign data', 'error');
    }
  },

  /** saveCampaign
   * Сохраняет кампанию (создание или обновление)
   * @param {Event} event - Событие отправки формы
   * @example
   * // Вызывается при отправке формы
   * campaignManager.saveCampaign(event);
   */
  async saveCampaign(event) {
    event.preventDefault();

    try {
      // Собираем данные формы
      const formData = {
        title: document.getElementById('campaignTitle').value,
        description: document.getElementById('campaignDescription').value,
        objective: document.getElementById('campaignObjective').value,
        budget_total: parseFloat(document.getElementById('campaignBudget').value),
        budget_daily: document.getElementById('campaignDailyBudget').value ?
          parseFloat(document.getElementById('campaignDailyBudget').value) : null,
        currency: document.getElementById('campaignCurrency').value,
        start_date: document.getElementById('campaignStartDate').value,
        end_date: document.getElementById('campaignEndDate').value,
        visibility: document.getElementById('campaignVisibility').value,
        landing_url: document.getElementById('campaignLandingUrl').value || null
      };

      // ИСПРАВЛЕНИЕ: Добавляем таргетинг правильно
      const ageRange = document.getElementById('targetAgeRange').value;
      const interests = document.getElementById('targetInterests').value
        .split(',').map(s => s.trim()).filter(s => s);
      const geo = document.getElementById('targetGeo').value
        .split(',').map(s => s.trim().toUpperCase()).filter(s => s);
      const gender = document.getElementById('targetGender').value;

      // ДОБАВЛЕНО: Получаем теги
      const tagsInput = document.getElementById('targetTags');
      const tags = tagsInput ? tagsInput.value
        .split(',').map(s => s.trim()).filter(s => s) : [];

      const primaryTagInput = document.getElementById('primaryTag');
      const primaryTag = primaryTagInput ? primaryTagInput.value.trim() : tags[0] || 'general';

      // Создаем объект таргетинга
      formData.targeting = {
        target_gender: gender,
        target_interests: interests,
        target_locations: geo,
        tags: tags, // Добавляем теги
        primary_tag: primaryTag // Добавляем основной тег
      };

      // Парсим возрастной диапазон
      if (ageRange) {
        const [min, max] = ageRange.split('-').map(n => parseInt(n.trim()));
        if (!isNaN(min) && !isNaN(max)) {
          formData.targeting.target_age_range = { min, max };
        }
      }

      // Валидация дат
      if (new Date(formData.end_date) <= new Date(formData.start_date)) {
        showNotification('End date must be after start date', 'error');
        return;
      }

      // Валидация бюджета
      if (formData.budget_daily && formData.budget_daily > formData.budget_total) {
        showNotification('Daily budget cannot exceed total budget', 'error');
        return;
      }

      // Определяем URL и метод
      const url = this.isEditMode ?
        `/api/campaigns/${this.currentCampaignId}` :
        '/api/campaigns';
      const method = this.isEditMode ? 'PUT' : 'POST';
      console.log(`Creating/updating campaign formdata:`, formData);

      // Для обновления отправляем поля напрямую, не оборачивая в campaign
      const requestData = this.isEditMode ? formData : {
        ...formData,
        targeting: Object.keys(formData.targeting).length > 0 ? formData.targeting : undefined
      };

      // Отправляем запрос
      const response = await apiFetch(url, {
        method: method,
        body: JSON.stringify(requestData)
      });

      if (response.success) {
        showNotification(
          this.isEditMode ? 'Campaign updated successfully' : 'Campaign created successfully',
          'success'
        );
        this.closeModal();
        this.loadCampaigns(this.currentPage);
      }
    } catch (error) {
      console.error('Error saving campaign:', error);
      showNotification(error.message || 'Error saving campaign', 'error');
    }
  },

  /** viewCampaign
   * Показывает детальную информацию о кампании
   * @param {number} id - ID кампании
   * @example
   * // Вызывается при клике на кнопку просмотра
   * campaignManager.viewCampaign(123);
   */
  async viewCampaign(id) {
    try {
      const response = await apiFetch(`/api/campaigns/${id}`, {
        method: 'GET'
      });

      if (response.success) {
        const campaign = response.data;
        console.log(`admin.js viewCampaign got answer:`, campaign); //DEBUG


        // Парсим данные таргетинга
        let targetingInfo = '';
        if (campaign.targeting) {
          const targeting = campaign.targeting;

          // Безопасный парсинг JSON полей
          const parseJsonField = (field, defaultValue = null) => {
            if (!field) return defaultValue;
            if (typeof field === 'string') {
              try {
                return JSON.parse(field);
              } catch (e) {
                console.warn(`Failed to parse field:`, e);
                return defaultValue;
              }
            }
            return field;
          };

          const ageRange = parseJsonField(targeting.target_age_range, {});
          const interests = parseJsonField(targeting.target_interests, []);
          const locations = parseJsonField(targeting.target_locations, []);
          const tags = parseJsonField(targeting.tags, []);

          targetingInfo = `
          <div class="detail-section">
            <h4>Target Audience</h4>
            <ul>
              ${ageRange.min || ageRange.max ?
              `<li><strong>Age:</strong> ${ageRange.min || 'any'} - ${ageRange.max || 'any'}</li>` : ''}
              ${targeting.target_gender && targeting.target_gender !== 'all' ?
              `<li><strong>Gender:</strong> ${targeting.target_gender}</li>` : ''}
              ${interests.length > 0 ?
              `<li><strong>Interests:</strong> ${interests.join(', ')}</li>` : ''}
              ${locations.length > 0 ?
              `<li><strong>Countries:</strong> ${locations.join(', ')}</li>` : ''}
              ${tags.length > 0 ?
              `<li><strong>Tags:</strong> ${tags.join(', ')}</li>` : ''}
              ${targeting.primary_tag ?
              `<li><strong>Primary Tag:</strong> ${targeting.primary_tag}</li>` : ''}
            </ul>
            ${!ageRange.min && !ageRange.max && (!targeting.target_gender || targeting.target_gender === 'all') &&
              interests.length === 0 && locations.length === 0 && tags.length === 0 ?
              '<p class="text-muted">No specific targeting configured</p>' : ''}
          </div>
        `;
        }

        const modalContent = `
        <h3>${this.escapeHtml(campaign.title)}</h3>
        
        <div class="detail-grid">
          <div class="detail-item">
            <strong>Status:</strong>
            <span class="status ${this.getStatusClass(campaign.status)}">
              ${this.formatStatus(campaign.status)}
            </span>
          </div>
          <div class="detail-item">
            <strong>Owner:</strong> ${campaign.owner_name || 'Unknown'}
          </div>
          <div class="detail-item">
            <strong>Objective:</strong> ${this.formatObjective(campaign.objective || '-')}
          </div>
          <div class="detail-item">
            <strong>Budget:</strong> $${this.formatCurrency(campaign.budget_total)} ${campaign.currency}
          </div>
          <div class="detail-item">
            <strong>Spent:</strong> $${this.formatCurrency(campaign.budget_spent)}
          </div>
          <div class="detail-item">
            <strong>Remaining:</strong> $${this.formatCurrency(campaign.budget_remaining || (campaign.budget_total - campaign.budget_spent))}
          </div>
          <div class="detail-item">
            <strong>Start Date:</strong> ${this.formatDate(campaign.start_date)}
          </div>
          <div class="detail-item">
            <strong>End Date:</strong> ${this.formatDate(campaign.end_date)}
          </div>
          <div class="detail-item">
            <strong>Completion:</strong> ${campaign.completion_rate || 0}%
          </div>
          <div class="detail-item">
            <strong>Visibility:</strong> ${campaign.visibility || 'public'}
          </div>
        </div>

        ${campaign.description ? `
          <div class="detail-section">
            <h4>Description</h4>
            <p>${this.escapeHtml(campaign.description)}</p>
          </div>
        ` : ''}

        ${campaign.landing_url ? `
          <div class="detail-section">
            <h4>Landing URL</h4>
            <p><a href="${campaign.landing_url}" target="_blank">${campaign.landing_url}</a></p>
          </div>
        ` : ''}

        ${targetingInfo}

        ${campaign.approval_status === 'rejected' && campaign.approval_notes ? `
          <div class="detail-section rejection-notes">
            <h4>Rejection Reason</h4>
            <p>${this.escapeHtml(campaign.approval_notes)}</p>
          </div>
        ` : ''}

        ${campaign.creatives && campaign.creatives.formatted_assets && campaign.creatives.formatted_assets.length > 0 ? `
          <div class="detail-section">
            <h4><i class="bi bi-images"></i> Campaign Creatives (${campaign.creatives.count})</h4>
            <div class="creatives-list">
              ${campaign.creatives.formatted_assets.map((creative, index) => `
                <div class="creative-item">
                  <div class="creative-header">
                    <span class="creative-type badge bg-info">
                      ${creative.type === 'text' ? '<i class="bi bi-card-text"></i>' :
            creative.type === 'image' ? '<i class="bi bi-image"></i>' :
              creative.type === 'video' ? '<i class="bi bi-play-circle"></i>' :
                '<i class="bi bi-collection"></i>'} 
                      ${creative.type}
                    </span>
                    <span class="creative-index">#${index + 1}</span>
                  </div>
                  ${creative.type === 'text' && creative.text ? `
                    <div class="creative-content">
                      <h6 class="creative-headline">${this.escapeHtml(creative.text.headline || '')}</h6>
                      <p class="creative-body">${this.escapeHtml(creative.text.body || '')}</p>
                      <span class="creative-cta">${this.escapeHtml(creative.text.cta || 'Learn More')}</span>
                    </div>
                  ` : ''}
                  ${creative.url ? `
                    <div class="creative-media">
                      ${creative.type === 'image' ?
              `<img src="${creative.url}" alt="Creative ${index + 1}" class="creative-thumbnail">` :
              `<a href="${creative.url}" target="_blank" class="creative-link">
                          <i class="bi bi-box-arrow-up-right"></i> View ${creative.type}
                        </a>`
            }
                    </div>
                  ` : ''}
                </div>
              `).join('')}
            </div>
            ${campaign.creatives.landing_url ? `
              <div class="mt-3">
                <strong><i class="bi bi-link"></i> Landing URL:</strong> 
                <a href="${campaign.creatives.landing_url}" target="_blank" class="text-primary">
                  ${campaign.creatives.landing_url}
                </a>
              </div>
            ` : ''}
          </div>
        ` : `
          <div class="detail-section">
            <h4><i class="bi bi-images"></i> Campaign Creatives</h4>
            <p class="text-muted">No creatives added to this campaign</p>
          </div>
        `}
      `;

        document.getElementById('campaignDetailsContent').innerHTML = modalContent;
        document.getElementById('campaignDetailsModal').style.display = 'block';
      }
    } catch (error) {
      console.error('Error viewing campaign:', error);
      showNotification('Error loading campaign details', 'error');
    }
  },

  showCreativeManager: function (campaignId) {
    const modal = document.createElement('div');
    modal.className = 'modal fade show';
    modal.style.display = 'block';
    modal.innerHTML = `
        <div class="modal-dialog modal-lg">
            <div class="modal-content">
                <div class="modal-header bg-primary text-white">
                    <h5 class="modal-title">
                        <i class="bi bi-images"></i> Manage Campaign Creatives
                    </h5>
                    <button type="button" class="btn-close btn-close-white" onclick="this.closest('.modal').remove(); document.querySelector('.modal-backdrop').remove()"></button>
                </div>
                <div class="modal-body">
                    <!-- Информационный блок -->
                    <div class="alert alert-info alert-dismissible fade show creative-info-box">
                        <h6 class="alert-heading">
                            <i class="bi bi-info-circle"></i> What are creatives?
                        </h6>
                        <p class="mb-2">Creatives are the advertisements that will be shown to your audience. You need at least one creative to launch your campaign.</p>
                        <hr class="my-2">
                        <small class="d-block">
                            <strong>Types of creatives:</strong>
                            <ul class="mb-0 ps-3">
                                <li><i class="bi bi-image"></i> Images (banners, graphics)</li>
                                <li><i class="bi bi-play-circle"></i> Videos</li>
                                <li><i class="bi bi-card-text"></i> Text ads</li>
                                <li><i class="bi bi-collection"></i> Carousels</li>
                            </ul>
                        </small>
                        <button type="button" class="btn-close" data-bs-dismiss="alert"></button>
                    </div>
                    
                    <!-- Форма добавления креатива -->
                    <div class="creative-form-container">
                        <h6 class="form-section-title">
                            <i class="bi bi-plus-circle"></i> Add a Text Creative
                        </h6>
                        <form id="creativeForm" class="creative-form">
                            <div class="row">
                                <div class="col-md-12 mb-3">
                                    <label class="form-label fw-bold">
                                        <i class="bi bi-type"></i> Headline 
                                        <span class="text-danger">*</span>
                                    </label>
                                    <input type="text" class="form-control" id="creativeHeadline" maxlength="100" required>
                                    <small class="text-muted">Eye-catching title for your ad (max 100 characters)</small>
                                </div>
                            </div>
                            
                            <div class="row">
                                <div class="col-md-12 mb-3">
                                    <label class="form-label fw-bold">
                                        <i class="bi bi-text-paragraph"></i> Description 
                                        <span class="text-danger">*</span>
                                    </label>
                                    <textarea class="form-control" id="creativeBody" rows="3" maxlength="500" required></textarea>
                                    <small class="text-muted">Main text of your advertisement (max 500 characters)</small>
                                </div>
                            </div>
                            
                            <div class="row">
                                <div class="col-md-6 mb-3">
                                    <label class="form-label fw-bold">
                                        <i class="bi bi-cursor"></i> Call to Action
                                    </label>
                                    <select class="form-control" id="creativeCTA">
                                        <option value="Learn More">Learn More</option>
                                        <option value="Shop Now">Shop Now</option>
                                        <option value="Sign Up">Sign Up</option>
                                        <option value="Get Started">Get Started</option>
                                        <option value="Contact Us">Contact Us</option>
                                        <option value="Download">Download</option>
                                        <option value="Try Free">Try Free</option>
                                    </select>
                                    <small class="text-muted">Button text that encourages action</small>
                                </div>
                                
                                <div class="col-md-6 mb-3">
                                    <label class="form-label fw-bold">
                                        <i class="bi bi-link-45deg"></i> Landing URL 
                                        <span class="text-danger">*</span>
                                    </label>
                                    <input type="url" class="form-control" id="landingURL" placeholder="https://example.com" required>
                                    <small class="text-muted">Where users will go when they click</small>
                                </div>
                            </div>
                            
                            <!-- Предпросмотр -->
                            <div class="creative-preview-section">
                                <h6 class="form-section-title">
                                    <i class="bi bi-eye"></i> Preview
                                </h6>
                                <div class="creative-preview">
                                    <div class="preview-headline" id="previewHeadline">Your headline will appear here</div>
                                    <div class="preview-body" id="previewBody">Your description will appear here</div>
                                    <button class="preview-cta" id="previewCTA">Learn More</button>
                                </div>
                            </div>
                        </form>
                    </div>
                </div>
                <div class="modal-footer">
                    <button type="button" class="btn btn-secondary" onclick="this.closest('.modal').remove(); document.querySelector('.modal-backdrop').remove()">
                        <i class="bi bi-x-circle"></i> Cancel
                    </button>
                    <button type="button" class="btn btn-primary" onclick="campaignManager.saveCreative(${campaignId})">
                        <i class="bi bi-plus-circle"></i> Add Creative
                    </button>
                </div>
            </div>
        </div>
    `;

    document.body.appendChild(modal);

    // Добавляем backdrop
    const backdrop = document.createElement('div');
    backdrop.className = 'modal-backdrop fade show';
    document.body.appendChild(backdrop);

    // Закрытие при клике на backdrop
    backdrop.onclick = () => {
      modal.remove();
      backdrop.remove();
    };

    // Добавляем интерактивность для предпросмотра
    document.getElementById('creativeHeadline').addEventListener('input', (e) => {
      document.getElementById('previewHeadline').textContent = e.target.value || 'Your headline will appear here';
    });

    document.getElementById('creativeBody').addEventListener('input', (e) => {
      document.getElementById('previewBody').textContent = e.target.value || 'Your description will appear here';
    });

    document.getElementById('creativeCTA').addEventListener('change', (e) => {
      document.getElementById('previewCTA').textContent = e.target.value;
    });
  },

  saveCreative: async function (campaignId) {
    const headline = document.getElementById('creativeHeadline').value;
    const body = document.getElementById('creativeBody').value;
    const cta = document.getElementById('creativeCTA').value;
    const landingUrl = document.getElementById('landingURL').value;

    if (!headline || !body || !landingUrl) {
      showNotification('Please fill in all required fields', 'error');
      return;
    }

    try {
      // Сначала получаем текущие данные кампании
      const campaignResponse = await apiFetch(`/api/campaigns/${campaignId}`);

      if (!campaignResponse.success) {
        throw new Error('Failed to load campaign data');
      }

      const campaign = campaignResponse.data;

      // Подготавливаем креатив
      const creative = {
        type: 'text',
        text: {
          headline: headline,
          body: body,
          cta: cta || 'Learn More'
        }
      };

      // Получаем существующие креативы
      let existingAssets = [];
      if (campaign.creatives && campaign.creatives.creative_assets) {
        try {
          // creative_assets может быть строкой или уже распарсенным массивом
          if (typeof campaign.creatives.creative_assets === 'string') {
            existingAssets = JSON.parse(campaign.creatives.creative_assets);
          } else if (Array.isArray(campaign.creatives.creative_assets)) {
            existingAssets = campaign.creatives.creative_assets;
          }
        } catch (e) {
          console.warn('Failed to parse existing creative assets, starting fresh', e);
          existingAssets = [];
        }
      }

      // Проверяем, что existingAssets - это массив
      if (!Array.isArray(existingAssets)) {
        console.warn('Existing assets is not an array, resetting to empty array');
        existingAssets = [];
      }

      // Добавляем новый креатив
      existingAssets.push(creative);

      // Обновляем креативы кампании
      // Отправляем как массив, бэкенд сам конвертирует в JSON
      const updateData = {
        creatives: {
          creative_assets: existingAssets, // Отправляем массив, не JSON-строку
          landing_url: landingUrl
        }
      };

      console.log('Sending update data:', updateData);

      const updateResponse = await apiFetch(`/api/campaigns/${campaignId}`, {
        method: 'PUT',
        body: JSON.stringify(updateData)
      });

      if (!updateResponse.success) {
        throw new Error(updateResponse.message || 'Failed to update campaign');
      }

      showNotification('Creative added successfully!', 'success');

      // Закрываем модальное окно
      const modal = document.querySelector('.modal');
      const backdrop = document.querySelector('.modal-backdrop');
      if (modal) modal.remove();
      if (backdrop) backdrop.remove();

      // Обновляем список кампаний
      this.loadCampaigns();
    } catch (error) {
      console.error('Error adding creative:', error);
      showNotification('Failed to add creative: ' + error.message, 'error');
    }
  },

  /** submitForApproval
   * Отправляет кампанию на модерацию
   * @param {number} id - ID кампании
   * @example
   * // Вызывается при клике на кнопку отправки на модерацию
   * campaignManager.submitForApproval(123);
   */
  submitForApproval: async function (campaignId) {
    if (!confirm('Submit this campaign for approval?')) return;

    try {
      await apiFetch(`/api/campaigns/${campaignId}/status`, {
        method: 'POST',
        body: JSON.stringify({ action: 'submit' })
      });

      showNotification('Campaign submitted for approval!', 'success');
      this.loadCampaigns();
    } catch (error) {
      // Проверяем, есть ли детальная информация об ошибках
      if (error.errors && Array.isArray(error.errors)) {
        let errorMessage = 'Campaign was rejected:\n';
        error.errors.forEach(err => {
          errorMessage += `• ${err}\n`;
        });

        if (error.warnings && error.warnings.length > 0) {
          errorMessage += '\nWarnings:\n';
          error.warnings.forEach(warn => {
            errorMessage += `• ${warn}\n`;
          });
        }

        alert(errorMessage);
      } else {
        showNotification('Failed to submit campaign: ' + error.message, 'error');
      }
    }
  },

  /** Запускает одобренную кампанию
 * @param {number} campaignId - ID кампании
 */
  async launchCampaign(campaignId) {
    if (!confirm('Launch this campaign? This will make it active and start spending your budget.')) {
      return;
    }

    try {
      const response = await apiFetch(`/api/campaigns/${campaignId}/status`, {
        method: 'POST',
        body: JSON.stringify({ action: 'launch' })
      });

      if (response.success) {
        showNotification('Campaign launched successfully!', 'success');
        this.loadCampaigns(this.currentPage);
      }
    } catch (error) {
      console.error('Error launching campaign:', error);
      showNotification(error.message || 'Failed to launch campaign', 'error');
    }
  },

  /** pauseCampaign
   * Приостанавливает активную кампанию
   * @param {number} id - ID кампании
   * @example
   * // Вызывается при клике на кнопку паузы
   * campaignManager.pauseCampaign(123);
   */
  async pauseCampaign(id) {
    if (!confirm('Pause this campaign?')) return;

    try {
      const response = await apiFetch(`/api/campaigns/${id}/status`, {
        method: 'POST',
        body: JSON.stringify({ action: 'pause' })
      });

      if (response.success) {
        showNotification('Campaign paused', 'success');
        this.loadCampaigns(this.currentPage);
      }
    } catch (error) {
      console.error('Error pausing campaign:', error);
      showNotification('Error pausing campaign', 'error');
    }
  },

  /** resumeCampaign
   * Возобновляет приостановленную кампанию
   * @param {number} id - ID кампании
   * @example
   * // Вызывается при клике на кнопку возобновления
   * campaignManager.resumeCampaign(123);
   */
  async resumeCampaign(id) {
    if (!confirm('Resume this campaign?')) return;

    try {
      const response = await apiFetch(`/api/campaigns/${id}/status`, {
        method: 'POST',
        body: JSON.stringify({ action: 'resume' })
      });

      if (response.success) {
        showNotification('Campaign resumed', 'success');
        this.loadCampaigns(this.currentPage);
      }
    } catch (error) {
      console.error('Error resuming campaign:', error);
      showNotification('Error resuming campaign', 'error');
    }
  },

  /** deleteCampaign
   * Удаляет кампанию (мягкое удаление)
   * @param {number} id - ID кампании
   * @example
   * // Вызывается при клике на кнопку удаления
   * campaignManager.deleteCampaign(123);
   */
  async deleteCampaign(id) {
    if (!confirm('Are you sure you want to delete this campaign?')) return;

    try {
      const response = await apiFetch(`/api/campaigns/${id}`, {
        method: 'DELETE'
      });

      if (response.success) {
        showNotification('Campaign deleted successfully', 'success');
        this.loadCampaigns(this.currentPage);
      }
    } catch (error) {
      console.error('Error deleting campaign:', error);
      showNotification('Error deleting campaign', 'error');
    }
  },

  /** showModerationModal
   * Показывает модальное окно модерации
   * @param {number} id - ID кампании
   * @example
   * // Вызывается при клике на кнопку модерации
   * campaignManager.showModerationModal(123);
   */
  showModerationModal(id) {
    this.currentCampaignId = id;
    document.getElementById('moderationForm').reset();
    document.getElementById('moderationModal').style.display = 'block';
  },

  /** moderateCampaign
   * Модерирует кампанию (approve/reject)
   * @param {Event} event - Событие отправки формы
   * @example
   * // Вызывается при отправке формы модерации
   * campaignManager.moderateCampaign(event);
   */
  async moderateCampaign(event) {
    event.preventDefault();

    try {
      const decision = document.querySelector('input[name="decision"]:checked').value;
      const notes = document.getElementById('moderationNotes').value;

      if (decision === 'rejected' && !notes) {
        showNotification('Please provide notes for rejection', 'error');
        return;
      }

      const response = await apiFetch(`/api/campaigns/${this.currentCampaignId}/moderate`, {
        method: 'POST',
        body: JSON.stringify({ status: decision, notes: notes })
      });

      if (response.success) {
        showNotification(`Campaign ${decision}`, 'success');
        this.closeModerationModal();
        this.loadCampaigns(this.currentPage);
      }
    } catch (error) {
      console.error('Error moderating campaign:', error);
      showNotification('Error moderating campaign', 'error');
    }
  },

  // Методы тегов

  setupTagInput() {
    const container = document.getElementById('tagInputContainer');
    const inputField = document.getElementById('tagInputField');
    const hiddenInput = document.getElementById('targetInterests');

    let selectedTags = [];
    let currentFocus = -1;

    inputField.addEventListener('input', async (e) => {
      const value = e.target.value.trim();

      if (value.length < 2) {
        this.closeTagAutocomplete();
        return;
      }

      const suggestions = await this.searchTags(value);
      this.showTagAutocomplete(inputField, suggestions, selectedTags);
    });

    inputField.addEventListener('keydown', (e) => {
      const items = document.querySelectorAll('.tag-autocomplete-item');

      if (e.key === 'ArrowDown') {
        e.preventDefault();
        currentFocus++;
        this.addActiveTag(items, currentFocus);
      } else if (e.key === 'ArrowUp') {
        e.preventDefault();
        currentFocus--;
        this.addActiveTag(items, currentFocus);
      } else if (e.key === 'Enter') {
        e.preventDefault();
        if (currentFocus > -1 && items[currentFocus]) {
          items[currentFocus].click();
        }
      } else if (e.key === 'Backspace' && !e.target.value && selectedTags.length > 0) {
        // Удаляем последний тег при нажатии Backspace на пустом поле
        this.removeTag(selectedTags[selectedTags.length - 1].id);
      }
    });

    inputField.addEventListener('blur', () => {
      setTimeout(() => this.closeTagAutocomplete(), 200);
    });
  },

  async searchTags(query) {
    try {
      const response = await apiFetch(`/api/tags/search?q=${encodeURIComponent(query)}&limit=10`);
      return response.data || [];
    } catch (error) {
      console.error('Error searching tags:', error);
      return [];
    }
  },

  showTagAutocomplete(input, suggestions, selectedTags) {
    this.closeTagAutocomplete();

    if (suggestions.length === 0) return;

    const selectedIds = selectedTags.map(t => t.id);
    const filteredSuggestions = suggestions.filter(tag => !selectedIds.includes(tag.id));

    if (filteredSuggestions.length === 0) return;

    const dropdown = document.createElement('div');
    dropdown.className = 'tag-autocomplete-dropdown';
    dropdown.id = 'tag-autocomplete';

    filteredSuggestions.forEach(tag => {
      const item = document.createElement('div');
      item.className = 'tag-autocomplete-item';
      item.innerHTML = `
            <span class="tag-badge category-${tag.category}">${this.escapeHtml(tag.name)}</span>
            <span class="tag-usage">${tag.usage_count} uses</span>
        `;

      item.addEventListener('click', () => {
        this.addTag(tag);
        input.value = '';
        this.closeTagAutocomplete();
      });

      dropdown.appendChild(item);
    });

    const container = input.closest('.tag-input-container');
    container.appendChild(dropdown);
  },

  addTag(tag) {
    const container = document.getElementById('tagInputContainer');
    const inputField = document.getElementById('tagInputField');
    const hiddenInput = document.getElementById('targetInterests');

    // Получаем текущий список тегов
    let selectedTags = JSON.parse(hiddenInput.value || '[]');

    // Проверяем, что тег еще не добавлен
    if (selectedTags.find(t => t.id === tag.id)) return;

    // Добавляем тег
    selectedTags.push({
      id: tag.id,
      name: tag.name,
      category: tag.category
    });

    // Создаем чип для тега
    const chip = document.createElement('div');
    chip.className = 'tag-chip';
    chip.dataset.tagId = tag.id;
    chip.innerHTML = `
        ${this.escapeHtml(tag.name)}
        <span class="remove-tag" onclick="campaignManager.removeTag(${tag.id})">&times;</span>
    `;

    // Вставляем чип перед полем ввода
    container.insertBefore(chip, inputField);

    // Обновляем скрытое поле
    hiddenInput.value = JSON.stringify(selectedTags);
  },

  removeTag(tagId) {
    const container = document.getElementById('tagInputContainer');
    const hiddenInput = document.getElementById('targetInterests');

    // Удаляем чип
    const chip = container.querySelector(`[data-tag-id="${tagId}"]`);
    if (chip) chip.remove();

    // Обновляем данные
    let selectedTags = JSON.parse(hiddenInput.value || '[]');
    selectedTags = selectedTags.filter(t => t.id !== tagId);
    hiddenInput.value = JSON.stringify(selectedTags);
  },

  closeTagAutocomplete() {
    const dropdown = document.getElementById('tag-autocomplete');
    if (dropdown) dropdown.remove();
  },

  addActiveTag(items, index) {
    if (!items) return false;

    // Удаляем активный класс со всех элементов
    for (let item of items) {
      item.classList.remove('selected');
    }

    // Корректируем индекс
    if (index >= items.length) index = 0;
    if (index < 0) index = items.length - 1;

    // Добавляем активный класс
    items[index].classList.add('selected');
    items[index].scrollIntoView({ block: 'nearest' });
  },

  // Метод для загрузки тегов при редактировании кампании
  loadCampaignTags(tags) {
    const hiddenInput = document.getElementById('targetInterests');
    hiddenInput.value = '';

    // Очищаем существующие чипы
    const container = document.getElementById('tagInputContainer');
    container.querySelectorAll('.tag-chip').forEach(chip => chip.remove());

    // Добавляем теги
    if (tags && tags.length > 0) {
      tags.forEach(tag => this.addTag(tag));
    }
  },

  // Вспомогательные методы

  /** closeModal
   * Закрывает модальное окно создания/редактирования
   * @private
   */
  closeModal() {
    document.getElementById('campaignModal').style.display = 'none';
    document.getElementById('campaignForm').reset();
  },

  /** closeDetailsModal
   * Закрывает модальное окно просмотра деталей
   * @private
   */
  closeDetailsModal() {
    document.getElementById('campaignDetailsModal').style.display = 'none';
  },

  /** closeModerationModal
   * Закрывает модальное окно модерации
   * @private
   */
  closeModerationModal() {
    document.getElementById('moderationModal').style.display = 'none';
    document.getElementById('moderationForm').reset();
  },

  /** showLoading
   * Показывает индикатор загрузки в таблице
   * @private
   */
  showLoading() {
    const tbody = document.getElementById('campaignsTableBody');
    if (tbody) {
      tbody.innerHTML = `
        <tr>
          <td colspan="10" class="loading">
            <div class="loading-spinner"></div>
            Loading campaigns...
          </td>
        </tr>
      `;
    }
  },

  /** showError
   * Показывает сообщение об ошибке в таблице
   * @param {string} message - Сообщение об ошибке
   * @private
   */
  showError(message) {
    const tbody = document.getElementById('campaignsTableBody');
    if (tbody) {
      tbody.innerHTML = `
        <tr>
          <td colspan="10" class="error">
            <i class="fas fa-exclamation-triangle"></i>
            <p>${message}</p>
            <button onclick="campaignManager.loadCampaigns()" class="btn btn-sm btn-primary">
              Try Again
            </button>
          </td>
        </tr>
      `;
    }
  },

  /** getStatusClass
   * Возвращает CSS класс для статуса кампании
   * @param {string} status - Статус кампании
   * @returns {string} CSS класс
   * @private
   */
  getStatusClass(status) {
    const statusClasses = {
      'draft': 'status-draft',
      'pending_approval': 'status-pending',
      'approved': 'status-approved',
      'active': 'status-active',
      'paused': 'status-paused',
      'completed': 'status-completed',
      'rejected': 'status-rejected'
    };
    return statusClasses[status] || '';
  },

  /** formatStatus
   * Форматирует статус для отображения
   * @param {string} status - Статус кампании
   * @returns {string} Отформатированный статус
   * @private
   */
  formatStatus(status) {
    const statusNames = {
      'draft': 'Draft',
      'pending_approval': 'Pending',
      'approved': 'Approved',
      'active': 'Active',
      'paused': 'Paused',
      'completed': 'Completed',
      'rejected': 'Rejected'
    };
    return statusNames[status] || status;
  },

  /** formatObjective
   * Форматирует цель кампании для отображения
   * @param {string} objective - Цель кампании
   * @returns {string} Отформатированная цель
   * @private
   */
  formatObjective(objective) {
    const objectiveNames = {
      'brand_awareness': 'Brand Awareness',
      'traffic': 'Traffic',
      'conversions': 'Conversions',
      'engagement': 'Engagement',
      'app_installs': 'App Installs',
      'video_views': 'Video Views',
      'lead_generation': 'Lead Generation'
    };
    return objectiveNames[objective] || objective;
  },

  /** formatDate
   * Форматирует дату для отображения
   * @param {string} date - Дата в ISO формате
   * @returns {string} Отформатированная дата
   * @private
   */
  formatDate(date) {
    if (!date) return '-';
    return new Date(date).toLocaleDateString('en-US', {
      year: 'numeric',
      month: 'short',
      day: 'numeric'
    });
  },

  /** formatCurrency
   * Форматирует число как валюту
   * @param {number} amount - Сумма
   * @returns {string} Отформатированная сумма
   * @private
   */
  formatCurrency(amount) {
    return parseFloat(amount || 0).toFixed(2).replace(/\B(?=(\d{3})+(?!\d))/g, ',');
  },

  /** escapeHtml
   * Экранирует HTML для безопасного отображения
   * @param {string} text - Текст для экранирования
   * @returns {string} Экранированный текст
   * @private
   */
  escapeHtml(text) {
    const div = document.createElement('div');
    div.textContent = text;
    return div.innerHTML;
  }
};

// Делаем объект доступным глобально
window.campaignManager = campaignManager;










// Менеджер для управления площадками
const platformManager = {
  currentPage: 1,
  itemsPerPage: 20,
  currentPlatformId: null,
  isEditMode: false,


  init() {
    this.setupEventListeners();
  },

  setupEventListeners() {
    // Форма создания/редактирования
    document.getElementById('platformForm').addEventListener('submit', (e) => {
      e.preventDefault();
      this.savePlatform();
    });

    // Форма модерации
    document.getElementById('platformModerationForm').addEventListener('submit', (e) => {
      e.preventDefault();
      this.moderatePlatform();
    });

    // Изменение модели ценообразования
    document.getElementById('platformPricingModel').addEventListener('change', (e) => {
      this.updatePricingFields(e.target.value);
    });

    // Проверка доступности URL
    let urlTimeout;
    document.getElementById('platformUrl').addEventListener('input', (e) => {
      clearTimeout(urlTimeout);
      urlTimeout = setTimeout(() => this.checkUrlAvailability(e.target.value), 500);
    });

    // Фильтры по Enter
    ['platformSearch', 'audienceMin', 'audienceMax'].forEach(id => {
      document.getElementById(id).addEventListener('keypress', (e) => {
        if (e.key === 'Enter') {
          this.loadPlatforms();
        }
      });
    });
  },

  async loadPlatforms(page = 1) {
    try {
      this.currentPage = page;

      const params = new URLSearchParams({
        page: page,
        limit: this.itemsPerPage,
        search: document.getElementById('platformSearch').value,
        type: document.getElementById('platformTypeFilter').value,
        status: document.getElementById('platformStatusFilter').value,
        pricing_model: document.getElementById('platformPricingFilter').value,
        verification_status: document.getElementById('verificationFilter').value,
        audience_min: document.getElementById('audienceMin').value,
        audience_max: document.getElementById('audienceMax').value
      });

      [...params.entries()].forEach(([key, value]) => {
        if (!value) params.delete(key);
      });

      const response = await apiFetch(`/api/platforms/all?${params}`);

      if (response.success) {
        this.displayPlatforms(response.data);
        this.displayPagination(response.pagination);
      }
    } catch (error) {
      console.error('Error loading platforms:', error);
      showNotification('Error loading platforms', 'error');
    }
  },

  displayPlatforms(platforms) {
    const tbody = document.getElementById('platformsTableBody');

    if (!tbody) {
      console.warn('Element not found: platformsTableBody');
      return;
    }

    if (platforms.length === 0) {
      tbody.innerHTML = '<tr><td colspan="11" class="empty">No platforms found</td></tr>';
      return;
    }

    tbody.innerHTML = platforms.map(platform => {
      const statusClass = this.getStatusClass(platform.status);
      const verificationClass = this.getVerificationClass(platform.verification_status);

      return `
      <tr>
        <td>${platform.id}</td>
        <td>
          <div>
            <strong>${this.escapeHtml(platform.name)}</strong>
            ${platform.url ? `<br><small><a href="${platform.url}" target="_blank" title="Visit platform">${this.truncateUrl(platform.url)}</a></small>` : ''}
          </div>
        </td>
        <td>
          <span class="platform-type" title="${this.formatType(platform.type)}">
            ${this.getTypeIcon(platform.type)} ${this.formatType(platform.type)}
          </span>
        </td>
        <td>${platform.owner_username || 'Unknown'}</td>
        <td><span class="status ${statusClass}">${platform.status}</span></td>
        <td><span class="verification ${verificationClass}">${platform.verification_status || 'unverified'}</span></td>
        <td>
          <div class="audience-info">
            <span class="audience-size">${this.formatAudience(platform.audience_size)}</span>
            ${platform.audience_verified ? '<span class="audience-verified">✓ Verified</span>' : ''}
          </div>
        </td>
        <td>
          <div class="pricing-info">
            <span class="pricing-model">${platform.pricing_model || '-'}</span>
            ${platform.currency ? `<span class="pricing-range">${platform.currency}</span>` : ''}
          </div>
        </td>
        <td>
          <div class="rating-display">
            <span class="stars">${this.formatRating(platform.rating)}</span>
            ${platform.total_reviews ? `<span class="rating-score">(${platform.total_reviews})</span>` : ''}
          </div>
        </td>
        <td>
          <div class="quality-score">
            <span class="quality-indicator ${this.getQualityClass(platform.quality_score)}"></span>
            <span>${platform.quality_score || 0}/10</span>
          </div>
        </td>
        <td class="action-buttons">
          ${this.generateActionButtons(platform)}
        </td>
      </tr>
    `;
    }).join('');
  },

  // Дополнительные методы форматирования:
  getTypeIcon(type) {
    const icons = {
      'website': '🌐',
      'telegram_channel': '📢',
      'telegram_group': '💬',
      'instagram': '📷',
      'youtube': '📺',
      'tiktok': '🎵',
      'facebook': '👥',
      'vk': '🔵',
      'email_newsletter': '📧',
      'mobile_app': '📱',
      'podcast': '🎙️',
      'other': '❓'
    };
    return icons[type] || '❓';
  },

  truncateUrl(url, maxLength = 30) {
    if (url.length <= maxLength) return url;
    return url.substring(0, maxLength) + '...';
  },

  getQualityClass(score) {
    if (score >= 7) return 'quality-high';
    if (score >= 4) return 'quality-medium';
    return 'quality-low';
  },

  async loadStats() {
    try {
      const response = await apiFetch('/api/platforms/all?limit=0');

      if (response.success && response.stats) {
        const stats = response.stats;
        const statsContainer = document.getElementById('platformStats');

        if (statsContainer) {
          statsContainer.style.display = 'flex';

          document.getElementById('platformStatTotal').textContent = stats.total || 0;
          document.getElementById('platformStatActive').textContent = stats.by_status?.active || 0;
          document.getElementById('platformStatVerified').textContent = stats.by_verification?.verified || 0;
          document.getElementById('platformStatAudience').textContent = this.formatAudience(stats.totals?.total_audience || 0);
          document.getElementById('platformStatQuality').textContent = stats.totals?.avg_quality_score || '0.0';
        }
      }
    } catch (error) {
      console.error('Error loading platform stats:', error);
    }
  },

  generateActionButtons(platform) {
    const buttons = [];

    // View
    buttons.push(`<button onclick="platformManager.viewPlatform(${platform.id})" class="btn btn-sm btn-info" title="View">
      <i class="fas fa-eye"></i>
    </button>`);

    // Edit (только для черновиков и отклоненных)
    if (['draft', 'rejected'].includes(platform.status)) {
      buttons.push(`<button onclick="platformManager.editPlatform(${platform.id})" class="btn btn-sm btn-primary" title="Edit">
        <i class="fas fa-edit"></i>
      </button>`);
    }

    // Status management
    if (platform.status === 'draft') {
      buttons.push(`<button onclick="platformManager.submitForReview(${platform.id})" class="btn btn-sm btn-success" title="Submit for Review">
        <i class="fas fa-paper-plane"></i>
      </button>`);
    } else if (platform.status === 'active') {
      buttons.push(`<button onclick="platformManager.pausePlatform(${platform.id})" class="btn btn-sm btn-warning" title="Pause">
        <i class="fas fa-pause"></i>
      </button>`);
    } else if (platform.status === 'paused') {
      buttons.push(`<button onclick="platformManager.activatePlatform(${platform.id})" class="btn btn-sm btn-success" title="Activate">
        <i class="fas fa-play"></i>
      </button>`);
    }

    // Moderation (для модераторов/админов)
    if (platform.moderation_status === 'pending' && (userData.is_admin || userData.is_moderator)) {
      buttons.push(`<button onclick="platformManager.showModerationModal(${platform.id})" class="btn btn-sm btn-purple" title="Moderate">
        <i class="fas fa-gavel"></i>
      </button>`);
    }

    // Verification (для модераторов/админов)
    if ((userData.is_admin || userData.is_moderator) && platform.verification_status !== 'verified') {
      buttons.push(`<button onclick="platformManager.showVerificationModal(${platform.id})" class="btn btn-sm btn-green" title="Verify">
        <i class="fas fa-check-circle"></i>
      </button>`);
    }

    // Archive
    if (platform.status !== 'archived') {
      buttons.push(`<button onclick="platformManager.archivePlatform(${platform.id})" class="btn btn-sm btn-danger" title="Archive">
        <i class="fas fa-archive"></i>
      </button>`);
    }

    return buttons.join(' ');
  },

  showCreateForm() {
    this.isEditMode = false;
    this.currentPlatformId = null;
    document.getElementById('platformModalTitle').textContent = 'Add Platform';
    document.getElementById('platformForm').reset();
    document.getElementById('platformCurrency').value = 'USD';
    document.getElementById('urlAvailability').textContent = '';
    document.getElementById('platformModal').style.display = 'block';
  },

  async editPlatform(id) {
    try {
      const response = await apiFetch(`/api/platforms/${id}`);

      if (response.success) {
        const platform = response.data;
        this.isEditMode = true;
        this.currentPlatformId = id;

        document.getElementById('platformModalTitle').textContent = 'Edit Platform';
        document.getElementById('platformName').value = platform.name;
        document.getElementById('platformType').value = platform.type;
        document.getElementById('platformUrl').value = platform.url;
        document.getElementById('platformDescription').value = platform.description || '';
        document.getElementById('platformAudience').value = platform.audience_size || 0;
        document.getElementById('platformPricingModel').value = platform.pricing_model;
        document.getElementById('platformCurrency').value = platform.currency || 'USD';

        this.updatePricingFields(platform.pricing_model, platform.pricing);
        document.getElementById('platformModal').style.display = 'block';
      }
    } catch (error) {
      console.error('Error loading platform:', error);
      showNotification('Error loading platform', 'error');
    }
  },

  async savePlatform() {
    try {
      if (!checkAuth()) return;

      const formData = {
        // Основные поля
        name: document.getElementById('platformName').value.trim(),
        type: document.getElementById('platformType').value,
        url: document.getElementById('platformUrl').value.trim(),
        description: document.getElementById('platformDescription').value.trim() || null,
        primary_category: document.getElementById('platformCategory')?.value || null,
        language: document.getElementById('platformLanguage')?.value || 'en',

        // Форматы рекламы
        ad_formats: {
          supports_banner: document.getElementById('supports_banner').checked,
          supports_native: document.getElementById('supports_native').checked,
          supports_video: document.getElementById('supports_video').checked,
          supports_carousel: document.getElementById('supports_carousel').checked,
          supports_stories: document.getElementById('supports_stories').checked,
          supports_audio: document.getElementById('supports_audio').checked
        },

        // Аудитория - передаем на верхнем уровне
        audience_size: parseInt(document.getElementById('platformAudience').value) || 0,

        // Модель ценообразования и валюта на верхнем уровне
        pricing_model: document.getElementById('platformPricingModel').value,
        currency: document.getElementById('platformCurrency').value || 'USD',

        // Собираем данные о ценах в зависимости от модели
        pricing: this.collectPricingData()
      };



      // Валидация обязательных полей
      if (!formData.name || !formData.type || !formData.url || !formData.pricing_model || !formData.ad_formats) {
        showNotification('Please fill in all required fields', 'error');
        return;
      }

      // Валидация URL
      try {
        new URL(formData.url);
      } catch (e) {
        showNotification('Please enter a valid URL', 'error');
        return;
      }

      const url = this.isEditMode ?
        `/api/platforms/${this.currentPlatformId}` :
        '/api/platforms/';
      const method = this.isEditMode ? 'PUT' : 'POST';

      console.log(`Platform ${this.isEditMode ? 'update' : 'create'} formdata:`, formData);

      const response = await apiFetch(url, {
        method: method,
        body: JSON.stringify(formData)
      });

      if (response.success) {
        showNotification(
          this.isEditMode ? 'Platform updated successfully' : 'Platform created successfully',
          'success'
        );
        this.closeModal();
        this.loadPlatforms(this.currentPage);
      }
    } catch (error) {
      console.error('Error saving platform:', error);
      showNotification(error.message || 'Error saving platform', 'error');
    }
  },

  updatePricingFields(model, pricing = {}) {
    const container = document.querySelector('.pricing-inputs');
    let html = '';

    switch (model) {
      case 'cpm':
        html = `<input type="number" id="priceCPM" placeholder="Price per 1000 impressions" 
                       step="0.01" min="0" value="${pricing.cpm || ''}">`;
        break;
      case 'cpc':
        html = `<input type="number" id="priceCPC" placeholder="Price per click" 
                       step="0.01" min="0" value="${pricing.cpc || ''}">`;
        break;
      case 'cpa':
        html = `<input type="number" id="priceCPA" placeholder="Price per action" 
                       step="0.01" min="0" value="${pricing.cpa || ''}">`;
        break;
      case 'flat_rate':
        html = `
          <input type="number" id="priceFlatDaily" placeholder="Daily rate" 
                 step="0.01" min="0" value="${pricing.flat_daily || ''}">
          <input type="number" id="priceFlatWeekly" placeholder="Weekly rate" 
                 step="0.01" min="0" value="${pricing.flat_weekly || ''}">
          <input type="number" id="priceFlatMonthly" placeholder="Monthly rate" 
                 step="0.01" min="0" value="${pricing.flat_monthly || ''}">
        `;
        break;
      case 'hybrid':
        html = `
          <input type="number" id="priceCPM" placeholder="CPM rate" 
                 step="0.01" min="0" value="${pricing.cpm || ''}">
          <input type="number" id="priceCPC" placeholder="CPC rate" 
                 step="0.01" min="0" value="${pricing.cpc || ''}">
        `;
        break;
    }

    container.innerHTML = html;
  },

  collectPricingData() {
    const model = document.getElementById('platformPricingModel').value;
    const pricing = {};

    switch (model) {
      case 'cpm':
        const cpmValue = parseFloat(document.getElementById('priceCPM')?.value);
        if (!isNaN(cpmValue) && cpmValue > 0) {
          pricing.cpm = cpmValue;
        }
        break;

      case 'cpc':
        const cpcValue = parseFloat(document.getElementById('priceCPC')?.value);
        if (!isNaN(cpcValue) && cpcValue > 0) {
          pricing.cpc = cpcValue;
        }
        break;

      case 'cpa':
        const cpaValue = parseFloat(document.getElementById('priceCPA')?.value);
        if (!isNaN(cpaValue) && cpaValue > 0) {
          pricing.cpa = cpaValue;
        }
        break;

      case 'flat_rate':
        const dailyValue = parseFloat(document.getElementById('priceFlatDaily')?.value);
        const weeklyValue = parseFloat(document.getElementById('priceFlatWeekly')?.value);
        const monthlyValue = parseFloat(document.getElementById('priceFlatMonthly')?.value);

        if (!isNaN(dailyValue) && dailyValue > 0) {
          pricing.flat_daily = dailyValue;
        }
        if (!isNaN(weeklyValue) && weeklyValue > 0) {
          pricing.flat_weekly = weeklyValue;
        }
        if (!isNaN(monthlyValue) && monthlyValue > 0) {
          pricing.flat_monthly = monthlyValue;
        }
        break;

      case 'hybrid':
        const hybridCpmValue = parseFloat(document.getElementById('priceCPM')?.value);
        const hybridCpcValue = parseFloat(document.getElementById('priceCPC')?.value);

        if (!isNaN(hybridCpmValue) && hybridCpmValue > 0) {
          pricing.cpm = hybridCpmValue;
        }
        if (!isNaN(hybridCpcValue) && hybridCpcValue > 0) {
          pricing.cpc = hybridCpcValue;
        }
        break;
    }

    return pricing;
  },

  async checkUrlAvailability(url) {
    if (!url) {
      document.getElementById('urlAvailability').textContent = '';
      return;
    }

    try {
      const response = await apiFetch(`/api/platforms/check-url?url=${encodeURIComponent(url)}`);

      const hint = document.getElementById('urlAvailability');
      if (response.data.available) {
        hint.textContent = '✓ URL is available';
        hint.style.color = 'green';
      } else {
        hint.textContent = '✗ URL is already registered';
        hint.style.color = 'red';
      }
    } catch (error) {
      console.error('Error checking URL:', error);
    }
  },

  async viewPlatform(id) {
    try {
      const response = await apiFetch(`/api/platforms/${id}`);

      if (response.success) {
        const platform = response.data;
        const modalContent = `
          <div class="platform-details">
            <h3>${this.escapeHtml(platform.name)}</h3>
            <div class="detail-grid">
              <div class="detail-item">
                <strong>Type:</strong> ${this.formatType(platform.type)}
              </div>
              <div class="detail-item">
                <strong>Status:</strong> 
                <span class="status ${this.getStatusClass(platform.status)}">${platform.status}</span>
              </div>
              <div class="detail-item">
                <strong>Owner:</strong> ${platform.owner_username}
              </div>
              <div class="detail-item">
                <strong>URL:</strong> <a href="${platform.url}" target="_blank">${platform.url}</a>
              </div>
              <div class="detail-item">
                <strong>Audience:</strong> ${this.formatAudience(platform.audience_size)}
              </div>
              <div class="detail-item">
                <strong>Pricing:</strong> ${this.formatPricing(platform.pricing_model, platform.pricing, platform.currency)}
              </div>
              <div class="detail-item">
                <strong>Verification:</strong> 
                <span class="verification ${this.getVerificationClass(platform.verification_status)}">${platform.verification_status}</span>
              </div>
              <div class="detail-item">
                <strong>Rating:</strong> ${this.formatRating(platform.rating)}
              </div>
              <div class="detail-item">
                <strong>Quality Score:</strong> ${platform.quality_score}/10
              </div>
            </div>
            
            ${platform.description ? `
              <div class="detail-section">
                <h4>Description</h4>
                <p>${this.escapeHtml(platform.description)}</p>
              </div>
            ` : ''}
            
            ${platform.moderation_notes ? `
              <div class="detail-section moderation-notes">
                <h4>Moderation Notes</h4>
                <p>${this.escapeHtml(platform.moderation_notes)}</p>
              </div>
            ` : ''}
          </div>
        `;

        this.showInfoModal('Platform Details', modalContent);
      }
    } catch (error) {
      console.error('Error viewing platform:', error);
      showNotification('Error loading platform details', 'error');
    }
  },

  async submitForReview(id) {
    if (!confirm('Submit this platform for review?')) return;

    try {
      const response = await apiFetch(`/api/platforms/${id}/status`, {
        method: 'PATCH',
        body: JSON.stringify({ status: 'pending_review' })
      });

      if (response.success) {
        showNotification('Platform submitted for review', 'success');
        this.loadPlatforms(this.currentPage);
      }
    } catch (error) {
      console.error('Error submitting platform:', error);
      showNotification('Error submitting platform', 'error');
    }
  },

  async pausePlatform(id) {
    if (!confirm('Pause this platform?')) return;

    try {
      const response = await apiFetch(`/api/platforms/${id}/status`, {
        method: 'PATCH',
        body: JSON.stringify({ status: 'paused' })
      });

      if (response.success) {
        showNotification('Platform paused', 'success');
        this.loadPlatforms(this.currentPage);
      }
    } catch (error) {
      console.error('Error pausing platform:', error);
      showNotification('Error pausing platform', 'error');
    }
  },

  async activatePlatform(id) {
    if (!confirm('Activate this platform?')) return;

    try {
      const response = await apiFetch(`/api/platforms/${id}/status`, {
        method: 'PATCH',
        body: JSON.stringify({ status: 'active' })
      });

      if (response.success) {
        showNotification('Platform activated', 'success');
        this.loadPlatforms(this.currentPage);
      }
    } catch (error) {
      console.error('Error activating platform:', error);
      showNotification('Error activating platform', 'error');
    }
  },

  async archivePlatform(id) {
    if (!confirm('Archive this platform? It will no longer be visible in searches.')) return;

    try {
      const response = await apiFetch(`/api/platforms/${id}`, {
        method: 'DELETE'
      });

      if (response.success) {
        showNotification('Platform archived', 'success');
        this.loadPlatforms(this.currentPage);
      }
    } catch (error) {
      console.error('Error archiving platform:', error);
      showNotification('Error archiving platform', 'error');
    }
  },

  showModerationModal(id) {
    this.currentPlatformId = id;
    document.getElementById('platformModerationForm').reset();
    document.getElementById('platformModerationModal').style.display = 'block';
  },

  async moderatePlatform() {
    try {
      const decision = document.querySelector('input[name="platformDecision"]:checked').value;
      const notes = document.getElementById('platformModerationNotes').value;

      if (['rejected', 'requires_changes'].includes(decision) && !notes) {
        showNotification('Please provide notes for this decision', 'error');
        return;
      }

      const response = await apiFetch(`/api/platforms/${this.currentPlatformId}/moderate`, {
        method: 'POST',
        body: JSON.stringify({ decision, notes })
      });

      if (response.success) {
        showNotification(`Platform ${decision}`, 'success');
        this.closeModerationModal();
        this.loadPlatforms(this.currentPage);
      }
    } catch (error) {
      console.error('Error moderating platform:', error);
      showNotification('Error moderating platform', 'error');
    }
  },

  async showVerificationModal(id) {
    const verificationOptions = ['pending', 'verified', 'failed', 'expired'];
    const modalContent = `
      <div class="verification-form">
        <h4>Update Verification Status</h4>
        <select id="verificationSelect" class="form-control">
          ${verificationOptions.map(status =>
      `<option value="${status}">${status.charAt(0).toUpperCase() + status.slice(1)}</option>`
    ).join('')}
        </select>
        <div class="form-actions" style="margin-top: 20px;">
          <button onclick="platformManager.updateVerification(${id})" class="btn btn-primary">Update</button>
          <button onclick="document.getElementById('infoModal').remove()" class="btn btn-secondary">Cancel</button>
        </div>
      </div>
    `;

    this.showInfoModal('Verify Platform', modalContent);
  },

  async updateVerification(id) {
    try {
      const status = document.getElementById('verificationSelect').value;

      const response = await apiFetch(`/api/platforms/${id}/verification`, {
        method: 'PATCH',
        body: JSON.stringify({ verification_status: status })
      });

      if (response.success) {
        showNotification('Verification status updated', 'success');
        document.getElementById('infoModal').remove();
        this.loadPlatforms(this.currentPage);
      }
    } catch (error) {
      console.error('Error updating verification:', error);
      showNotification('Error updating verification', 'error');
    }
  },

  async loadPendingModeration() {
    try {
      const response = await apiFetch('/api/admin/platforms/pending');

      if (response.success) {
        this.displayPlatforms(response.data);
        this.displayPagination(response.pagination);
      }
    } catch (error) {
      console.error('Error loading pending platforms:', error);
      showNotification('Error loading pending platforms', 'error');
    }
  },

  displayPagination(pagination) {
    const container = document.getElementById('platformPagination');
    const { page, pages, total } = pagination;

    if (pages <= 1) {
      container.innerHTML = '';
      return;
    }

    let html = '<div class="pagination-info">Total: ' + total + ' platforms</div>';
    html += '<div class="pagination-buttons">';

    if (page > 1) {
      html += `<button onclick="platformManager.loadPlatforms(${page - 1})" class="btn btn-sm">Previous</button>`;
    }

    for (let i = 1; i <= pages; i++) {
      if (i === 1 || i === pages || (i >= page - 2 && i <= page + 2)) {
        html += `<button onclick="platformManager.loadPlatforms(${i})" 
                         class="btn btn-sm ${i === page ? 'btn-primary' : ''}">${i}</button>`;
      } else if (i === page - 3 || i === page + 3) {
        html += '<span>...</span>';
      }
    }

    if (page < pages) {
      html += `<button onclick="platformManager.loadPlatforms(${page + 1})" class="btn btn-sm">Next</button>`;
    }

    html += '</div>';
    container.innerHTML = html;
  },

  closeModal() {
    document.getElementById('platformModal').style.display = 'none';
    document.getElementById('platformForm').reset();
  },

  closeModerationModal() {
    document.getElementById('platformModerationModal').style.display = 'none';
    document.getElementById('platformModerationForm').reset();
  },

  showInfoModal(title, content) {
    const existingModal = document.getElementById('infoModal');
    if (existingModal) {
      existingModal.remove();
    }

    const modal = document.createElement('div');
    modal.id = 'infoModal';
    modal.className = 'modal';
    modal.style.display = 'flex';
    modal.innerHTML = `
      <div class="modal-content large-modal">
        <span class="close">&times;</span>
        <h3>${title}</h3>
        ${content}
      </div>
    `;

    document.body.appendChild(modal);

    const closeBtn = modal.querySelector('.close');
    closeBtn.onclick = () => modal.remove();

    modal.onclick = (e) => {
      if (e.target === modal) {
        modal.remove();
      }
    };
  },

  // Вспомогательные методы форматирования
  getStatusClass(status) {
    const statusClasses = {
      'draft': 'status-draft',
      'pending_review': 'status-pending',
      'active': 'status-active',
      'paused': 'status-paused',
      'suspended': 'status-suspended',
      'rejected': 'status-rejected',
      'archived': 'status-archived'
    };
    return statusClasses[status] || '';
  },

  getVerificationClass(status) {
    const verificationClasses = {
      'unverified': 'verification-unverified',
      'pending': 'verification-pending',
      'verified': 'verification-verified',
      'failed': 'verification-failed',
      'expired': 'verification-expired'
    };
    return verificationClasses[status] || '';
  },

  formatType(type) {
    const typeNames = {
      'website': 'Website',
      'telegram_channel': 'Telegram Channel',
      'telegram_group': 'Telegram Group',
      'instagram': 'Instagram',
      'youtube': 'YouTube',
      'tiktok': 'TikTok',
      'facebook': 'Facebook',
      'vk': 'VK',
      'email_newsletter': 'Email Newsletter',
      'mobile_app': 'Mobile App',
      'podcast': 'Podcast',
      'other': 'Other'
    };
    return typeNames[type] || type;
  },

  formatAudience(size) {
    if (!size) return '0';
    if (size >= 1000000) return (size / 1000000).toFixed(1) + 'M';
    if (size >= 1000) return (size / 1000).toFixed(1) + 'K';
    return size.toString();
  },

  formatPricing(model, pricing, currency) {
    if (!pricing) return '-';

    const curr = currency || 'USD';
    const symbol = { 'USD': '$', 'EUR': '€', 'GBP': '£', 'RUB': '₽' }[curr] || curr;

    switch (model) {
      case 'cpm':
        return `${symbol}${pricing.cpm || 0} CPM`;
      case 'cpc':
        return `${symbol}${pricing.cpc || 0} CPC`;
      case 'cpa':
        return `${symbol}${pricing.cpa || 0} CPA`;
      case 'flat_rate':
        if (pricing.flat_daily) return `${symbol}${pricing.flat_daily}/day`;
        if (pricing.flat_weekly) return `${symbol}${pricing.flat_weekly}/week`;
        if (pricing.flat_monthly) return `${symbol}${pricing.flat_monthly}/month`;
        return '-';
      case 'hybrid':
        return 'Hybrid';
      default:
        return '-';
    }
  },

  formatRating(rating) {
    if (!rating) return '☆☆☆☆☆';
    const stars = Math.round(rating);
    return '★'.repeat(stars) + '☆'.repeat(5 - stars);
  },

  escapeHtml(text) {
    const div = document.createElement('div');
    div.textContent = text;
    return div.innerHTML;
  }
};
// Добавляем platformManager в window
window.platformManager = platformManager;






// Tag Manager для управления тегами
const tagManager = {
  currentPage: 1,
  itemsPerPage: 20,
  currentEditTagId: null,
  autocompleteCache: {},

  init() {
    this.setupEventListeners();
    this.loadTags();
    this.loadStats();
  },

  setupEventListeners() {
    // Форма создания тега
    document.getElementById('createTagForm').addEventListener('submit', (e) => {
      e.preventDefault();
      this.createTag();
    });

    // Форма редактирования тега
    document.getElementById('editTagForm').addEventListener('submit', (e) => {
      e.preventDefault();
      this.updateTag();
    });

    // Форма создания связи
    document.getElementById('createRelationForm').addEventListener('submit', (e) => {
      e.preventDefault();
      this.createRelation();
    });

    // Поиск по Enter
    document.getElementById('tagSearch').addEventListener('keypress', (e) => {
      if (e.key === 'Enter') {
        this.loadTags();
      }
    });

    // Настройка автодополнения для полей связей
    this.setupAutocomplete('relationTag1');
    this.setupAutocomplete('relationTag2');
  },

  async loadTags(page = 1) {
    try {
      this.currentPage = page;

      const params = new URLSearchParams({
        page: page,
        limit: this.itemsPerPage,
        search: document.getElementById('tagSearch').value,
        category: document.getElementById('tagCategoryFilter').value,
        sort: document.getElementById('tagSortBy').value
      });

      const response = await apiFetch(`/api/tags?${params}`);

      if (response.success) {
        this.displayTags(response.data);
        this.displayPagination(response.pagination);
      }
    } catch (error) {
      console.error('Error loading tags:', error);
      showNotification('Failed to load tags', 'error');
    }
  },

  async loadStats() {
    try {
      const [allTags, popularTags, categories] = await Promise.all([
        apiFetch('/api/tags?limit=1000'),
        apiFetch('/api/tags/popular?limit=1'),
        apiFetch('/api/tags/categories')
      ]);

      // Обновляем статистику
      document.getElementById('tagStatTotal').textContent = allTags.data?.length || 0;
      document.getElementById('tagStatCategories').textContent = categories.data?.length || 0;
      document.getElementById('tagStatMostUsed').textContent = popularTags.data?.[0]?.name || 'N/A';

      // Считаем общее использование
      const totalUsage = allTags.data?.reduce((sum, tag) => sum + (tag.usage_count || 0), 0) || 0;
      document.getElementById('tagStatUsage').textContent = this.formatNumber(totalUsage);
    } catch (error) {
      console.error('Error loading tag stats:', error);
    }
  },

  displayTags(tags) {
    const tbody = document.getElementById('tagsTableBody');

    if (tags.length === 0) {
      tbody.innerHTML = '<tr><td colspan="7" class="empty">No tags found</td></tr>';
      return;
    }

    tbody.innerHTML = tags.map(tag => `
            <tr>
                <td>${tag.id}</td>
                <td>
                    <span class="tag-badge category-${tag.category}">
                        ${this.escapeHtml(tag.name)}
                    </span>
                </td>
                <td>${this.formatCategory(tag.category)}</td>
                <td>${tag.usage_count || 0}</td>
                <td>
                    <div class="related-tags-list">
                        ${this.getRelatedTagsHtml(tag.id)}
                    </div>
                </td>
                <td>${this.formatDate(tag.created_at)}</td>
                <td>
                    <div class="action-buttons">
                        <button onclick="tagManager.editTag(${tag.id})" class="btn btn-sm btn-primary">
                            <i class="fas fa-edit"></i>
                        </button>
                        <button onclick="tagManager.deleteTag(${tag.id})" class="btn btn-sm btn-danger">
                            <i class="fas fa-trash"></i>
                        </button>
                        <button onclick="tagManager.viewRelations(${tag.id})" class="btn btn-sm btn-info">
                            <i class="fas fa-link"></i>
                        </button>
                    </div>
                </td>
            </tr>
        `).join('');
  },

  async createTag() {
    try {
      const tagData = {
        name: document.getElementById('tagName').value,
        category: document.getElementById('tagCategory').value,
        description: document.getElementById('tagDescription').value
      };

      const response = await apiFetch('/api/tags', {
        method: 'POST',
        body: JSON.stringify(tagData)
      });

      if (response.success) {
        showNotification('Tag created successfully', 'success');
        document.getElementById('createTagForm').reset();
        this.loadTags();
        this.loadStats();
      }
    } catch (error) {
      console.error('Error creating tag:', error);
      showNotification(error.message || 'Failed to create tag', 'error');
    }
  },

  async editTag(id) {
    try {
      const response = await apiFetch(`/api/tags/${id}`);

      if (response.success) {
        const tag = response.data;
        this.currentEditTagId = id;

        document.getElementById('editTagId').value = tag.id;
        document.getElementById('editTagName').value = tag.name;
        document.getElementById('editTagCategory').value = tag.category;
        document.getElementById('editTagDescription').value = tag.description || '';

        document.getElementById('editTagModal').style.display = 'block';
      }
    } catch (error) {
      console.error('Error loading tag:', error);
      showNotification('Failed to load tag', 'error');
    }
  },

  async updateTag() {
    try {
      const updates = {
        name: document.getElementById('editTagName').value,
        category: document.getElementById('editTagCategory').value,
        description: document.getElementById('editTagDescription').value
      };

      const response = await apiFetch(`/api/tags/${this.currentEditTagId}`, {
        method: 'PUT',
        body: JSON.stringify(updates)
      });

      if (response.success) {
        showNotification('Tag updated successfully', 'success');
        this.closeEditModal();
        this.loadTags(this.currentPage);
      }
    } catch (error) {
      console.error('Error updating tag:', error);
      showNotification(error.message || 'Failed to update tag', 'error');
    }
  },

  async deleteTag(id) {
    if (!confirm('Are you sure you want to delete this tag?')) return;

    try {
      const response = await apiFetch(`/api/tags/${id}`, {
        method: 'DELETE'
      });

      if (response.success) {
        showNotification('Tag deleted successfully', 'success');
        this.loadTags(this.currentPage);
        this.loadStats();
      }
    } catch (error) {
      console.error('Error deleting tag:', error);
      showNotification(error.message || 'Failed to delete tag', 'error');
    }
  },

  setupAutocomplete(inputId) {
    const input = document.getElementById(inputId);
    let currentFocus = -1;

    input.addEventListener('input', async (e) => {
      const value = e.target.value;

      if (value.length < 2) {
        this.closeAutocomplete();
        return;
      }

      const suggestions = await this.searchTags(value);
      this.showAutocomplete(input, suggestions);
    });

    input.addEventListener('keydown', (e) => {
      const items = document.querySelectorAll('.tag-autocomplete-item');

      if (e.key === 'ArrowDown') {
        e.preventDefault();
        currentFocus++;
        this.addActive(items, currentFocus);
      } else if (e.key === 'ArrowUp') {
        e.preventDefault();
        currentFocus--;
        this.addActive(items, currentFocus);
      } else if (e.key === 'Enter') {
        e.preventDefault();
        if (currentFocus > -1 && items[currentFocus]) {
          items[currentFocus].click();
        }
      }
    });

    input.addEventListener('blur', () => {
      setTimeout(() => this.closeAutocomplete(), 200);
    });
  },

  async searchTags(query) {
    try {
      const response = await apiFetch(`/api/tags/search?q=${encodeURIComponent(query)}`);
      return response.data || [];
    } catch (error) {
      console.error('Error searching tags:', error);
      return [];
    }
  },

  showAutocomplete(input, suggestions) {
    this.closeAutocomplete();

    if (suggestions.length === 0) return;

    const dropdown = document.createElement('div');
    dropdown.className = 'tag-autocomplete-dropdown';
    dropdown.id = 'autocomplete-dropdown';

    suggestions.forEach(tag => {
      const item = document.createElement('div');
      item.className = 'tag-autocomplete-item';
      item.innerHTML = `
                <span class="tag-name">${this.escapeHtml(tag.name)}</span>
                <span class="tag-category">${this.formatCategory(tag.category)}</span>
                <span class="tag-usage">${tag.usage_count} uses</span>
            `;

      item.addEventListener('click', () => {
        input.value = tag.name;
        input.dataset.tagId = tag.id;
        this.closeAutocomplete();
      });

      dropdown.appendChild(item);
    });

    input.parentNode.appendChild(dropdown);
  },

  closeAutocomplete() {
    const dropdown = document.getElementById('autocomplete-dropdown');
    if (dropdown) {
      dropdown.remove();
    }
  },

  addActive(items, index) {
    if (!items) return false;

    this.removeActive(items);

    if (index >= items.length) index = 0;
    if (index < 0) index = items.length - 1;

    items[index].classList.add('selected');
  },

  removeActive(items) {
    for (let item of items) {
      item.classList.remove('selected');
    }
  },

  showRelationsModal() {
    document.getElementById('tagRelationsModal').style.display = 'block';
    this.loadRelationsNetwork();
  },

  closeRelationsModal() {
    document.getElementById('tagRelationsModal').style.display = 'none';
  },

  closeEditModal() {
    document.getElementById('editTagModal').style.display = 'none';
    this.currentEditTagId = null;
  },

  async loadRelationsNetwork() {
    this.visualizeRelations();
  },

  async visualizeRelations() {
    try {
      const response = await apiFetch('/api/tags/relations/graph');

      if (!response.success || !response.data) {
        throw new Error('Failed to load relations data');
      }

      const container = document.getElementById('tagNetworkChart');

      // Опции для vis.js
      const options = {
        nodes: {
          shape: 'dot',
          scaling: {
            min: 10,
            max: 30
          },
          font: {
            size: 12,
            face: 'Tahoma'
          }
        },
        edges: {
          width: 0.15,
          color: { inherit: 'both' },
          smooth: {
            type: 'continuous'
          }
        },
        physics: {
          enabled: true,
          solver: 'forceAtlas2Based',
          forceAtlas2Based: {
            gravitationalConstant: -26,
            centralGravity: 0.005,
            springLength: 230,
            springConstant: 0.18
          },
          stabilization: {
            iterations: 2000
          }
        },
        interaction: {
          hover: true,
          tooltipDelay: 200,
          hideEdgesOnDrag: true
        }
      };

      // Создаем сеть
      const network = new vis.Network(container, response.data, options);

      // Обработчики событий
      network.on("click", function (params) {
        if (params.nodes.length > 0) {
          const nodeId = params.nodes[0];
          const node = response.data.nodes.find(n => n.id === nodeId);
          if (node) {
            tagManager.showTagDetails(nodeId);
          }
        }
      });

    } catch (error) {
      console.error('Error visualizing tag relations:', error);
      document.getElementById('tagNetworkChart').innerHTML =
        '<p style="text-align: center; padding: 50px; color: #999;">Failed to load visualization</p>';
    }
  },

  getRelatedTagsHtml(tagId) {
    // Временная заглушка - в реальности нужно загружать связанные теги
    return '<span class="related-tag">Loading...</span>';
  },

  displayPagination(pagination) {
    const container = document.getElementById('tagPagination');
    if (!pagination || pagination.totalPages <= 1) {
      container.innerHTML = '';
      return;
    }

    let html = '<div class="pagination-buttons">';

    if (pagination.page > 1) {
      html += `<button onclick="tagManager.loadTags(${pagination.page - 1})" class="btn btn-sm">Previous</button>`;
    }

    for (let i = 1; i <= pagination.totalPages; i++) {
      if (i === 1 || i === pagination.totalPages || (i >= pagination.page - 2 && i <= pagination.page + 2)) {
        html += `<button onclick="tagManager.loadTags(${i})" 
                         class="btn btn-sm ${i === pagination.page ? 'btn-primary' : ''}">${i}</button>`;
      } else if (i === pagination.page - 3 || i === pagination.page + 3) {
        html += '<span>...</span>';
      }
    }

    if (pagination.page < pagination.totalPages) {
      html += `<button onclick="tagManager.loadTags(${pagination.page + 1})" class="btn btn-sm">Next</button>`;
    }

    html += '</div>';
    container.innerHTML = html;
  },

  // Вспомогательные методы
  formatCategory(category) {
    const categories = {
      'interest': 'Interest',
      'demographic': 'Demographic',
      'behavior': 'Behavior',
      'industry': 'Industry',
      'other': 'Other'
    };
    return categories[category] || category;
  },

  formatDate(date) {
    if (!date) return '-';
    return new Date(date).toLocaleDateString();
  },

  formatNumber(num) {
    return num.toLocaleString();
  },

  escapeHtml(text) {
    const div = document.createElement('div');
    div.textContent = text;
    return div.innerHTML;
  }
};

// Добавляем в глобальный scope
window.tagManager = tagManager;







function showNotification(message, type = 'info', duration = 5000) {
  // Создаем контейнер если его нет
  let container = document.getElementById('notification-container');

  if (!container) {
    container = document.createElement('div');
    container.id = 'notification-container';
    container.style.cssText = `
      position: fixed;
      top: 20px;
      right: 20px;
      z-index: 9999;
      display: flex;
      flex-direction: column;
      gap: 10px;
      max-width: 400px;
    `;
    document.body.appendChild(container);
  }

  // Создаем уведомление
  const notification = document.createElement('div');
  notification.className = `notification notification-${type}`;

  // Стили в зависимости от типа
  const styles = {
    success: {
      background: 'linear-gradient(135deg, #10b981 0%, #059669 100%)',
      icon: '✓'
    },
    error: {
      background: 'linear-gradient(135deg, #ef4444 0%, #dc2626 100%)',
      icon: '✕'
    },
    warning: {
      background: 'linear-gradient(135deg, #f59e0b 0%, #d97706 100%)',
      icon: '⚠'
    },
    info: {
      background: 'linear-gradient(135deg, #3b82f6 0%, #2563eb 100%)',
      icon: 'ℹ'
    }
  };

  const style = styles[type] || styles.info;

  notification.style.cssText = `
    background: ${style.background};
    color: white;
    padding: 16px 20px;
    border-radius: 12px;
    box-shadow: 0 4px 12px rgba(0,0,0,0.15);
    display: flex;
    align-items: center;
    gap: 12px;
    animation: slideIn 0.3s cubic-bezier(0.68, -0.55, 0.265, 1.55);
    position: relative;
    overflow: hidden;
    backdrop-filter: blur(10px);
    min-width: 300px;
  `;

  notification.innerHTML = `
    <div style="
      width: 32px;
      height: 32px;
      background: rgba(255,255,255,0.2);
      border-radius: 50%;
      display: flex;
      align-items: center;
      justify-content: center;
      font-size: 18px;
      font-weight: bold;
      flex-shrink: 0;
    ">${style.icon}</div>
    <div style="flex: 1; padding-right: 20px;">
      <div style="font-weight: 600; margin-bottom: 2px; text-transform: capitalize;">${type}</div>
      <div style="font-size: 14px; opacity: 0.9; line-height: 1.4;">${message}</div>
    </div>
    <button onclick="this.parentElement.remove()" style="
      position: absolute;
      top: 8px;
      right: 8px;
      background: none;
      border: none;
      color: white;
      font-size: 20px;
      cursor: pointer;
      opacity: 0.7;
      transition: opacity 0.2s;
      padding: 4px 8px;
      line-height: 1;
    " onmouseover="this.style.opacity='1'" onmouseout="this.style.opacity='0.7'">&times;</button>
    <div style="
      position: absolute;
      bottom: 0;
      left: 0;
      height: 3px;
      background: rgba(255,255,255,0.3);
      animation: shrinkWidth ${duration}ms linear forwards;
    "></div>
  `;

  container.appendChild(notification);

  // Автоудаление
  setTimeout(() => {
    notification.style.animation = 'slideOut 0.3s ease-out forwards';
    setTimeout(() => notification.remove(), 300);
  }, duration);
}
// Обновляем CSS анимации
if (!document.getElementById('notification-styles')) {
  const style = document.createElement('style');
  style.id = 'notification-styles';
  style.textContent = `
    @keyframes slideIn {
      from { 
        transform: translateX(120%);
        opacity: 0;
      }
      to { 
        transform: translateX(0);
        opacity: 1;
      }
    }
    
    @keyframes slideOut {
      from { 
        transform: translateX(0);
        opacity: 1;
      }
      to { 
        transform: translateX(120%);
        opacity: 0;
      }
    }
    
    @keyframes shrinkWidth {
      from { width: 100%; }
      to { width: 0%; }
    }
    
    .notification {
      transition: all 0.3s ease;
    }
    
    .notification:hover {
      transform: translateX(-5px);
      box-shadow: 0 6px 20px rgba(0,0,0,0.2);
    }
  `;
  document.head.appendChild(style);
}
// Добавить CSS анимации
const style = document.createElement('style');
style.textContent = `
  @keyframes slideIn {
    from { transform: translateX(100%); opacity: 0; }
    to { transform: translateX(0); opacity: 1; }
  }
  @keyframes slideOut {
    from { transform: translateX(0); opacity: 1; }
    to { transform: translateX(100%); opacity: 0; }
  }
`;
document.head.appendChild(style);

// Инициализация при загрузке страницы
document.addEventListener("DOMContentLoaded", () => {

  if (!getToken()) {
    console.log('No token found, redirecting to login');
    window.location.href = "login.html";
    return;
  }

  if (!userData || !userData.id) {
    console.error('User data not properly initialized:', userData);
    showNotification('Authentication error. Please login again.', 'error');
    setTimeout(() => {
      window.location.href = 'login.html';
    }, 2000);
    return;
  }

  // console.log('Admin panel initialized with user:', userData); // debug

  try {
    // Загружаем данные сразу для всех секций
    loadUsers();
    campaignManager.init();
    campaignManager.loadCampaigns();
    campaignManager.loadStats();

    platformManager.init();
    platformManager.loadPlatforms();
    platformManager.loadStats();

    tagManager.init();

    // Настраиваем обработчики форм
    setupFormEventListeners();

  } catch (error) {
    console.error('Error during initialization:', error);
  }
});

// Переносим setupFormEventListeners обратно
function setupFormEventListeners() {
  // Привязка событий форм
  const editUserForm = document.getElementById("editUserForm");
  if (editUserForm) {
    editUserForm.addEventListener("submit", saveEditUser);
  }

  // Создание нового пользователя
  const createUserForm = document.getElementById("create-user-form");
  if (createUserForm) {
    createUserForm.replaceWith(createUserForm.cloneNode(true));
    const newForm = document.getElementById("create-user-form");
    let isSubmitting = false;

    newForm.addEventListener("submit", async (event) => {
      event.preventDefault();

      if (isSubmitting) {
        return;
      }

      isSubmitting = true;
      const submitButton = event.target.querySelector('button[type="submit"]');
      if (submitButton) {
        submitButton.disabled = true;
        submitButton.textContent = 'Creating...';
      }

      try {
        const formData = {
          username: document.getElementById("new-username").value.trim(),
          email: document.getElementById("new-email").value.trim(),
          password: document.getElementById("new-password").value,
          is_admin: document.getElementById("new-is_admin").checked,
          is_moderator: document.getElementById("new-is_moderator").checked
        };

        console.log(`Creating new user, form data:`, formData);
        const result = await apiFetch('/api/users/register', {
          method: 'POST',
          body: JSON.stringify(formData)
        });

        showNotification(`User "${result.user.username}" created successfully!`, 'success');
        event.target.reset();
        await loadUsers();

      } catch (error) {
        console.error('Error creating user:', error);

        let errorMessage = error.message || 'Failed to create user';

        // Специальная обработка известных ошибок
        if (error.message.includes('already exists') || error.message.includes('already registered')) {
          errorMessage = 'Username or email already exists';
        } else if (error.message.includes('Username can only contain')) {
          errorMessage = 'Username can only contain letters and numbers';
        } else if (error.message.includes('email')) {
          errorMessage = 'Please provide a valid email address';
        } else if (error.message.includes('password')) {
          errorMessage = error.message; // Показываем полное сообщение о пароле
        }

        showNotification(errorMessage, 'error');
      } finally {
        isSubmitting = false;
        if (submitButton) {
          submitButton.disabled = false;
          submitButton.textContent = 'Create User';
        }
      }
    });
  }

  // Закрытие модалок
  const modals = document.querySelectorAll(".modal");
  modals.forEach((modal) => {
    const closeBtn = modal.querySelector(".close");
    if (closeBtn) {
      closeBtn.addEventListener("click", () => {
        modal.style.display = "none";
      });
    }

    modal.addEventListener("click", (e) => {
      if (e.target === modal) {
        modal.style.display = "none";
      }
    });
  });
};
