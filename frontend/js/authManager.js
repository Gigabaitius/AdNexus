class authManager {
    constructor() {
        // Приватное состояние
        this._state = {
            userData: null,
            accessToken: null,
            refreshToken: null,
            tokenExpiresAt: null,
            isAuthenticated: false,
            isRefreshing: false
        };

        // Очередь запросов при обновлении токена
        this._failedQueue = [];

        // Подписчики на изменения
        this._subscribers = new Set();

        // Таймер для обновления токена
        this._refreshTimer = null;

        // Конфигурация
        this._config = {
            baseURL: 'http://localhost:3000',
            tokenRefreshMargin: 30000, // 30 секунд до истечения
            storageKey: {
                accessToken: 'token',
                refreshToken: 'refreshToken'
            }
        };
    }

    // ИНИЦИАЛИЗАЦИЯ
    async init() {
        return new Promise(async (resolve, reject) => {
            try {
                // 1. Загрузка
                const accessToken = localStorage.getItem("token");
                const refreshToken = localStorage.getItem("refreshToken");

                if (!accessToken) {
                    resolve({ isAuthenticated: false });
                    console.log(`Logout on access token missing.`);
                    this.logout();
                    return;
                }

                // 2. Декодирование
                const payload = this._decodeToken(accessToken);
                if (!payload) {
                    resolve({ isAuthenticated: false });
                    console.log(`Logout on payload missing.`);
                    logout();
                    return;
                }

                let expiresAt = new Date(payload.exp * 1000);
                // 3. Проверка истечения
                if (this._isTokenExpired(expiresAt)) {
                    try {
                        await this._refreshToken();
                    } catch (e) {
                        console.log(`Logout on refresh fail.`);
                        logout();
                        throw new Error("Refresh fail", e);
                    }
                }

                // 4. Сохранение состояния
                this._state = {
                    accessToken,
                    refreshToken,
                    userData: this._extractUserData(payload),
                    tokenExpiresAt: expiresAt,
                    isAuthenticated: true,
                    isRefreshing: false
                };

                // 5. Планирование обновления
                this._scheduleTokenRefresh();

                // 6. Возврат результата
                resolve({
                    isAuthenticated: true,
                    userData: this._state.userData
                });

            } catch (error) {
                console.error('Auth init error:', error);
                resolve({ isAuthenticated: false });
            }
        });
    }

    // ОСНОВНЫЕ МЕТОДЫ
    async login(credentials) {
        let usernameOrEmail = credentials.usernameOrEmail;
        let password = credentials.password;
        try { // 1. POST /api/users/login
            const data = await this.fetch(`${this._config.baseURL}/api/users/login`, {
                method: "POST",
                headers: { "Content-Type": "application/json" },
                body: JSON.stringify({ usernameOrEmail, password }),
            });
            console.log("POST login answer:/n", data);
            if (!data.success) {
                console.log(`Throwing error on login...`);
                throw new Error(data.message || 'Login failed');
            }

            // Сохраняем данные
            const decoded = this._decodeToken(data.accessToken);
            console.log(`Decoded token in login: `, decoded);
            localStorage.setItem("token", data.accessToken);
            console.log(`Local storage set: `, "token", data.accessToken);
            localStorage.setItem("refreshToken", data.refreshToken);
            console.log(`Local storage set: `, data.refreshToken);
            localStorage.setItem("user", JSON.stringify(data.user));
            console.log(`Local storage set: `, "user", JSON.stringify(data.user));
            this._setState({
                accessToken: data.accessToken,
                refreshToken: data.refreshToken,
                tokenExpiresAt: new Date(decoded.exp * 1000),
                userData: this._extractUserData(decoded),
                isAuthenticated: true
            });

            // Планируем обновление
            this._scheduleTokenRefresh();

            // Уведомляем подписчиков
            this._notify('login', this._state.userData);

            return {
                success: true,
                userData: this._state.userData
            };
        } catch (err) {
            return {
                success: false,
                error: err.message
            };
        }
    }
    async logout() {
        /*
        1. Отправить POST /api/users/logout (опционально)
        2. Очистить таймер обновления
        3. Очистить состояние
        4. Очистить storage
        5. Уведомить подписчиков('logout')
        */
        try {
            if (this._state.refreshToken) {
                await this.fetch(`${this._config.baseURL}/api/users/logout`, {
                    method: 'POST',
                    headers: {
                        'Content-Type': 'application/json',
                        'Authorization': `Bearer ${this._state.accessToken}`
                    },
                    body: JSON.stringify({
                        refreshToken: this._state.refreshToken
                    })
                });
            }
        } catch (err) {
            console.log(`Logout request met an error`, err);
        } finally {
            this._clearTimer();
            this._clearAuth();
            this._notify('logout');
        }
    }
    async register(userData) {
        /*
        1. Отправить POST /api/users/register
        2. ЕСЛИ успешно:
           - Автоматически войти с полученными credentials
        3. ИНАЧЕ:
           - Вернуть ошибку с деталями валидации
        */
        try {
            const data = await this.fetch(`${this._config.baseURL}/api/users/register`, {
                method: 'POST',
                headers: { "Content-Type": "application/json" },
                body: JSON.stringify(userData)
            });
            console.log("Fetch got response:", data)
            if (!data.ok) {
                const errors = data.errors || [data.message];
                throw new Error(errors.join(', '));
            }
            if (data.accessToken && data.refreshToken) {
                return await this.login({
                    usernameOrEmail: userData.email,
                    password: userData.password
                });
            }
            return { success: true };
        } catch (err) {
            return {
                success: false,
                err
            }
        }
    }
    async fetch(url, options = {}) {
        /*
        1. Добавить токен к заголовкам
        2. Выполнить запрос
        3. ЕСЛИ 401:
           - ЕСЛИ уже идёт обновление:
             - Добавить в очередь
             - Ждать обновления
             - Повторить запрос
           - ИНАЧЕ:
             - Запустить обновление токена
             - Обработать очередь
             - Повторить запрос
        4. Вернуть результат
        */

        if (!this._state.accessToken && !url.includes('/login') && !url.includes('/register')) {
            throw new Error('Not authenticated');
        }

        const headers = {
            'Content-Type': 'application/json',
            ...options.headers
        };

        if (this._state.accessToken) {
            headers['Authorization'] = `Bearer ${this._state.accessToken}`;
        }

        const fullUrl = url.startsWith('http') ? url : `${this._config.baseURL}${url}`;
        try {
            const res = await fetch(fullUrl, {
                ...options,
                headers
            });
            if (res.status === 401) {
                if (this._state.isRefreshing) {
                    return new Promise((resolve, reject) => {
                        this._failedQueue.push({
                            resolve: () => resolve(this.fetch(url, options)),
                            reject
                        });
                    });
                }


                this._state.isRefreshing = true;

                try {
                    await this._refreshToken();
                    return this.fetch(url.options);
                } catch (err) {
                    this._processQueue(err);
                    throw err;
                } finally {
                    this._state.isRefreshing = false;
                }
            }
            const data = await res.json();
            if (!res.ok) {
                throw new Error(data.message || `Request failed: ${res.status}`);
            }
            return data;
        } catch (err) {
            throw err;
        }
    }
    checkAuth() {
        /*
        1. Проверить isAuthenticated
        2. Проверить срок действия токена
        3. Вернуть boolean
        */
        if (!this._state.isAuthenticated || !this._state.tokenExpiresAt) {
            return false;
        }
        return new Date() < this._state.tokenExpiresAt;
    }

    // ВСПОМОГАТЕЛЬНЫЕ
    async _refreshToken() {
        /*
            1. Проверить наличие refresh token
            2. Отправить POST /api/users/refresh
            3. ЕСЛИ успешно:
               - Сохранить новые токены
               - Обновить userData
               - Перезапустить таймер
               - Обработать очередь (success)
            4. ИНАЧЕ:
               - Очистить авторизацию
               - Обработать очередь (error)
               - Выбросить ошибку
        */
        if (!this._state.refreshToken) {
            throw new Error('No refresh token');
        }
        try {
            const data = await this.fetch(`${this._config.baseURL}/api/users/refresh`, {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({ refreshToken: this._state.refreshToken })
            });
            if (!data.success) {
                throw new Error(data.message || 'Token refresh failed');
            }
            localStorage.setItem("token", data.accessToken);
            localStorage.setItem("refreshToken", data.refreshToken);
            const decoded = this._decodeToken(data.accessToken);
            this._setState({
                accessToken: data.accessToken,
                refreshToken: data.refreshToken,
                tokenExpiresAt: new Date(decoded.exp * 1000),
                userData: this._extractUserData(decoded)
            });
            console.log(`Refresh token rotated!`);
            this._scheduleTokenRefresh();
            this._processQueue(null, data.accessToken);
            this._notify('tokenRefreshed');
        } catch (error) {
            this._clearAuth();
            this._processQueue(error);
            throw error;
        }
    }
    _scheduleTokenRefresh() {
        clearTimeout(this._refreshTimer);

        if (!this._state.tokenExpiresAt) return;
        const now = new Date().getTime();
        const expiresAt = this._state.tokenExpiresAt.getTime();
        const refreshAt = expiresAt - this._config.tokenRefreshMargin;
        const timeout = Math.max(0, refreshAt - now);

        this._refreshTimer = setTimeout(() => {
            this._refreshToken().catch(error => {
                console.log(`Scheduled refresh failed`, error);
                this._notify('authError', error);
            });
        }, timeout);
    }
    _clearTimer() {
        clearTimeout(this._refreshTimer);
    }
    _decodeToken(accessToken) {
        try {
            const parts = accessToken.split('.');
            if (parts.length !== 3) return null;
            const payload = JSON.parse(atob(parts[1]));
            return payload;
        } catch {
            return null;
        }
    }
    _extractUserData(payload) {
        return {
            id: payload.id,
            username: payload.username,
            email: payload.email,
            is_admin: payload.is_admin || false,
            is_moderator: payload.is_moderator || false
        };
    }
    _isTokenExpired(tokenExpiresAt) {
        let currentTime = new Date();
        if (currentTime > tokenExpiresAt + 30000) {
            return true;
        } else {
            return false;
        }
    }
    _notify(event, data) {
        this._subscribers.forEach(callback => {
            try {
                callback(event, data);
            } catch (error) {
                console.error('Subscriber error:', error);
            }
        });
    }
    _clearAuth() {
        clearTimeout(this._refreshTimer);
        this._setState({
            userData: null,
            accessToken: null,
            refreshToken: null,
            isAuthenticated: false,
            isRefreshing: false,
            tokenExpiresAt: null
        });
        // 2. Очистить localStorage
        localStorage.removeItem("token");
        localStorage.removeItem("refreshToken");
        localStorage.removeItem("user");
    }
    _setState(updates) {
        this._state = { ...this._state, ...updates };
    }
    _processQueue(error, token = null) {
        this._failedQueue.forEach(promise => {
            if (error) {
                promise.reject(error);
            } else {
                promise.resolve(token);
            }
        });
        this._failedQueue = [];
    }

    // API ДЛЯ ПОДПИСКИ
    subscribe(callback) {
        // Добавляем callback в массив
        this._subscribers.add(callback);

        // Возвращаем функцию отписки
        return () => {
            this._subscribers.delete(callback);
        };
    }

    // ГЕТТЕРЫ
    get isAuthenticated() {
        return this._state.isAuthenticated && this.checkAuth();
    }
    get userData() {
        return this._state.userData;
    }
    get token() {
        return this._state.accessToken;
    }
}

export default new authManager;