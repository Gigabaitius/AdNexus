--
-- PostgreSQL database dump
--

\restrict GQKCIScQ0lrUMWHuCI8YmySaZ6x65f0JHsFAi4cyV9hGFGueKP6O4i3se3NSZ4j

-- Dumped from database version 17.6
-- Dumped by pg_dump version 17.6

-- Started on 2025-08-29 13:32:19

SET statement_timeout = 0;
SET lock_timeout = 0;
SET idle_in_transaction_session_timeout = 0;
SET transaction_timeout = 0;
SET client_encoding = 'UTF8';
SET standard_conforming_strings = on;
SELECT pg_catalog.set_config('search_path', '', false);
SET check_function_bodies = false;
SET xmloption = content;
SET client_min_messages = warning;
SET row_security = off;

--
-- TOC entry 5554 (class 1262 OID 16387)
-- Name: adnexus; Type: DATABASE; Schema: -; Owner: postgres
--

CREATE DATABASE adnexus WITH TEMPLATE = template0 ENCODING = 'UTF8' LOCALE_PROVIDER = libc LOCALE = 'Russian_Russia.1251';


ALTER DATABASE adnexus OWNER TO postgres;

\unrestrict GQKCIScQ0lrUMWHuCI8YmySaZ6x65f0JHsFAi4cyV9hGFGueKP6O4i3se3NSZ4j
\connect adnexus
\restrict GQKCIScQ0lrUMWHuCI8YmySaZ6x65f0JHsFAi4cyV9hGFGueKP6O4i3se3NSZ4j

SET statement_timeout = 0;
SET lock_timeout = 0;
SET idle_in_transaction_session_timeout = 0;
SET transaction_timeout = 0;
SET client_encoding = 'UTF8';
SET standard_conforming_strings = on;
SELECT pg_catalog.set_config('search_path', '', false);
SET check_function_bodies = false;
SET xmloption = content;
SET client_min_messages = warning;
SET row_security = off;

--
-- TOC entry 5 (class 2615 OID 2200)
-- Name: public; Type: SCHEMA; Schema: -; Owner: pg_database_owner
--

CREATE SCHEMA public;


ALTER SCHEMA public OWNER TO pg_database_owner;

--
-- TOC entry 5555 (class 0 OID 0)
-- Dependencies: 5
-- Name: SCHEMA public; Type: COMMENT; Schema: -; Owner: pg_database_owner
--

COMMENT ON SCHEMA public IS 'standard public schema';


--
-- TOC entry 316 (class 1255 OID 18039)
-- Name: audit_platform_status_changes(); Type: FUNCTION; Schema: public; Owner: postgres
--

CREATE FUNCTION public.audit_platform_status_changes() RETURNS trigger
    LANGUAGE plpgsql
    AS $$ BEGIN
    IF NEW.status != OLD.status THEN
        INSERT INTO audit_log (user_id, action, entity_type, entity_id, old_values, new_values)
        VALUES (
            NEW.user_id,
            'status_change',
            'platform',
            NEW.id,
            json_build_object('status', OLD.status)::TEXT,
            json_build_object('status', NEW.status)::TEXT
        );
    END IF;
    RETURN NEW;
END;
$$;


ALTER FUNCTION public.audit_platform_status_changes() OWNER TO postgres;

--
-- TOC entry 286 (class 1255 OID 16472)
-- Name: audit_user_balance_changes(); Type: FUNCTION; Schema: public; Owner: postgres
--

CREATE FUNCTION public.audit_user_balance_changes() RETURNS trigger
    LANGUAGE plpgsql
    AS $$ BEGIN
    IF NEW.balance != OLD.balance THEN
        INSERT INTO audit_log (user_id, action, entity_type, entity_id, old_values, new_values)
        VALUES (
            NEW.user_id,
            'balance_change',
            'user_finances',
            NEW.user_id,
            json_build_object('balance', OLD.balance)::TEXT,
            json_build_object('balance', NEW.balance, 'difference', NEW.balance - OLD.balance)::TEXT
        );
    END IF;
    RETURN NEW;
END;
$$;


ALTER FUNCTION public.audit_user_balance_changes() OWNER TO postgres;

--
-- TOC entry 319 (class 1255 OID 18045)
-- Name: award_loyalty_points_on_campaign_complete(); Type: FUNCTION; Schema: public; Owner: postgres
--

CREATE FUNCTION public.award_loyalty_points_on_campaign_complete() RETURNS trigger
    LANGUAGE plpgsql
    AS $$
DECLARE
    points_to_award INTEGER;
BEGIN
    IF NEW.status = 'completed' AND OLD.status != 'completed' THEN
        points_to_award := CAST(NEW.budget_spent * 0.01 AS INTEGER);
            UPDATE user_loyalty
        SET 
            loyalty_points = loyalty_points + points_to_award,
            total_points_earned = total_points_earned + points_to_award
        WHERE user_id = NEW.user_id;
    END IF;
    RETURN NEW;
END;
$$;


ALTER FUNCTION public.award_loyalty_points_on_campaign_complete() OWNER TO postgres;

--
-- TOC entry 284 (class 1255 OID 17486)
-- Name: calculate_platform_quality_score(); Type: FUNCTION; Schema: public; Owner: postgres
--

CREATE FUNCTION public.calculate_platform_quality_score() RETURNS trigger
    LANGUAGE plpgsql
    AS $$ BEGIN
    NEW.quality_score = (
        (COALESCE(NEW.rating, 0) * 2) + 
        (CASE WHEN NEW.avg_ctr > 2 THEN 10 ELSE NEW.avg_ctr * 5 END) +
        (CASE WHEN NEW.avg_conversion_rate > 5 THEN 10 ELSE NEW.avg_conversion_rate * 2 END)
    ) / 3;
    RETURN NEW;
END;
$$;


ALTER FUNCTION public.calculate_platform_quality_score() OWNER TO postgres;

--
-- TOC entry 324 (class 1255 OID 18094)
-- Name: calculate_user_rating(integer); Type: FUNCTION; Schema: public; Owner: postgres
--

CREATE FUNCTION public.calculate_user_rating(p_user_id integer) RETURNS numeric
    LANGUAGE plpgsql
    AS $$
DECLARE
    v_rating DECIMAL(3,2);
BEGIN
    SELECT 
        COALESCE(AVG(
            CASE 
                WHEN pp.rating IS NOT NULL THEN pp.rating
                WHEN cp.quality_score IS NOT NULL THEN cp.quality_score / 2
                ELSE 5.0
            END
        ), 5.0)
    INTO v_rating
    FROM users u
    LEFT JOIN platforms p ON u.id = p.user_id
    LEFT JOIN platform_performance pp ON p.id = pp.platform_id
    LEFT JOIN campaigns c ON u.id = c.user_id
    LEFT JOIN campaign_performance cp ON c.id = cp.campaign_id
    WHERE u.id = p_user_id;
    RETURN v_rating;
END;
$$;


ALTER FUNCTION public.calculate_user_rating(p_user_id integer) OWNER TO postgres;

--
-- TOC entry 321 (class 1255 OID 18084)
-- Name: campaign_create_related_records(); Type: FUNCTION; Schema: public; Owner: postgres
--

CREATE FUNCTION public.campaign_create_related_records() RETURNS trigger
    LANGUAGE plpgsql
    AS $$ BEGIN
    -- Создаем записи для всех связанных таблиц кампании
    INSERT INTO campaign_targeting (campaign_id) VALUES (NEW.id);
    INSERT INTO campaign_creatives (campaign_id) VALUES (NEW.id);
    INSERT INTO campaign_optimization (campaign_id) VALUES (NEW.id);
    INSERT INTO campaign_performance (campaign_id) VALUES (NEW.id);
    INSERT INTO campaign_scheduling (campaign_id) VALUES (NEW.id);
    RETURN NEW;
END;
$$;


ALTER FUNCTION public.campaign_create_related_records() OWNER TO postgres;

--
-- TOC entry 307 (class 1255 OID 17824)
-- Name: campaign_targeting_update_fts(); Type: FUNCTION; Schema: public; Owner: postgres
--

CREATE FUNCTION public.campaign_targeting_update_fts() RETURNS trigger
    LANGUAGE plpgsql
    AS $$ BEGIN
    UPDATE campaigns 
    SET fts_vector = to_tsvector('english', 
        COALESCE(title, '') || ' ' || 
        COALESCE(description, '') || ' ' || 
        COALESCE(NEW.tags, '')
    )
    WHERE id = NEW.campaign_id;
    RETURN NEW;
END;
$$;


ALTER FUNCTION public.campaign_targeting_update_fts() OWNER TO postgres;

--
-- TOC entry 285 (class 1255 OID 17612)
-- Name: campaigns_fts_trigger(); Type: FUNCTION; Schema: public; Owner: postgres
--

CREATE FUNCTION public.campaigns_fts_trigger() RETURNS trigger
    LANGUAGE plpgsql
    AS $$
DECLARE
    tags_text TEXT;
BEGIN
    -- Получаем теги из campaign_targeting если они существуют
    SELECT tags INTO tags_text FROM campaign_targeting WHERE campaign_id = NEW.id;
    NEW.fts_vector := to_tsvector('english', 
        COALESCE(NEW.title, '') || ' ' || 
        COALESCE(NEW.description, '') || ' ' || 
        COALESCE(tags_text, '')
    );
    RETURN NEW;
END;
$$;


ALTER FUNCTION public.campaigns_fts_trigger() OWNER TO postgres;

--
-- TOC entry 317 (class 1255 OID 18041)
-- Name: check_subscription_limits_on_platform_create(); Type: FUNCTION; Schema: public; Owner: postgres
--

CREATE FUNCTION public.check_subscription_limits_on_platform_create() RETURNS trigger
    LANGUAGE plpgsql
    AS $$
DECLARE
    platform_count INTEGER;
    subscription_plan TEXT;
BEGIN
    -- Получаем план подписки и количество платформ
    SELECT uf.subscription_plan INTO subscription_plan
    FROM user_finances uf WHERE uf.user_id = NEW.user_id;
    SELECT COUNT(*) INTO platform_count
    FROM platforms WHERE user_id = NEW.user_id;
    -- Проверяем лимиты для бесплатного плана
    IF subscription_plan = 'free' AND platform_count >= 3 THEN
        RAISE EXCEPTION 'Free plan allows only 3 platforms';
    END IF;
    RETURN NEW;
END;
$$;


ALTER FUNCTION public.check_subscription_limits_on_platform_create() OWNER TO postgres;

--
-- TOC entry 312 (class 1255 OID 17953)
-- Name: decrement_tag_usage_on_platform_tag_delete(); Type: FUNCTION; Schema: public; Owner: postgres
--

CREATE FUNCTION public.decrement_tag_usage_on_platform_tag_delete() RETURNS trigger
    LANGUAGE plpgsql
    AS $$ BEGIN
    UPDATE tags SET usage_count = usage_count - 1 WHERE id = OLD.tag_id;
    RETURN OLD;
END;
$$;


ALTER FUNCTION public.decrement_tag_usage_on_platform_tag_delete() OWNER TO postgres;

--
-- TOC entry 309 (class 1255 OID 17870)
-- Name: hold_funds_on_transaction_create(); Type: FUNCTION; Schema: public; Owner: postgres
--

CREATE FUNCTION public.hold_funds_on_transaction_create() RETURNS trigger
    LANGUAGE plpgsql
    AS $$ BEGIN
    IF NEW.type IN ('campaign_payment', 'platform_earning') AND NEW.from_user_id IS NOT NULL THEN
        UPDATE user_finances 
        SET balance_on_hold = balance_on_hold + NEW.amount
        WHERE user_id = NEW.from_user_id;
    END IF;
    RETURN NEW;
END;
$$;


ALTER FUNCTION public.hold_funds_on_transaction_create() OWNER TO postgres;

--
-- TOC entry 311 (class 1255 OID 17951)
-- Name: increment_tag_usage_on_platform_tag_insert(); Type: FUNCTION; Schema: public; Owner: postgres
--

CREATE FUNCTION public.increment_tag_usage_on_platform_tag_insert() RETURNS trigger
    LANGUAGE plpgsql
    AS $$ BEGIN
    UPDATE tags SET usage_count = usage_count + 1 WHERE id = NEW.tag_id;
    RETURN NEW;
END;
$$;


ALTER FUNCTION public.increment_tag_usage_on_platform_tag_insert() OWNER TO postgres;

--
-- TOC entry 323 (class 1255 OID 18093)
-- Name: jsonb_update(jsonb, jsonb); Type: FUNCTION; Schema: public; Owner: postgres
--

CREATE FUNCTION public.jsonb_update(target jsonb, updates jsonb) RETURNS jsonb
    LANGUAGE plpgsql
    AS $$ BEGIN
    RETURN target || updates;
END;
$$;


ALTER FUNCTION public.jsonb_update(target jsonb, updates jsonb) OWNER TO postgres;

--
-- TOC entry 318 (class 1255 OID 18043)
-- Name: notify_on_campaign_approved(); Type: FUNCTION; Schema: public; Owner: postgres
--

CREATE FUNCTION public.notify_on_campaign_approved() RETURNS trigger
    LANGUAGE plpgsql
    AS $$ BEGIN
    IF NEW.approval_status = 'approved' AND OLD.approval_status != 'approved' THEN
        INSERT INTO notifications (user_id, type, title, message, action_url, priority)
        VALUES (
            NEW.user_id,
            'campaign_approved',
            'Ваша кампания одобрена!',
            'Кампания "' || NEW.title || '" прошла модерацию и готова к запуску.',
            '/campaigns/' || NEW.id,
            'high'
        );
    END IF;
    RETURN NEW;
END;
$$;


ALTER FUNCTION public.notify_on_campaign_approved() OWNER TO postgres;

--
-- TOC entry 320 (class 1255 OID 18047)
-- Name: notify_on_platform_booked(); Type: FUNCTION; Schema: public; Owner: postgres
--

CREATE FUNCTION public.notify_on_platform_booked() RETURNS trigger
    LANGUAGE plpgsql
    AS $$
DECLARE
    platform_name TEXT;
    platform_owner_id INTEGER;
BEGIN
    -- Получаем информацию о площадке
    SELECT p.name, p.user_id INTO platform_name, platform_owner_id
    FROM platforms p WHERE p.id = NEW.platform_id;
    -- Создаем уведомление для владельца площадки
    INSERT INTO notifications (user_id, type, title, message, action_url, priority)
    VALUES (
        platform_owner_id,
        'platform_booked',
        'Новое бронирование площадки',
        'Ваша площадка "' || platform_name || '" забронирована для кампании.',
        '/bookings/' || NEW.id,
        'normal'
    );
    RETURN NEW;
END;
$$;


ALTER FUNCTION public.notify_on_platform_booked() OWNER TO postgres;

--
-- TOC entry 315 (class 1255 OID 18037)
-- Name: platform_create_related_records(); Type: FUNCTION; Schema: public; Owner: postgres
--

CREATE FUNCTION public.platform_create_related_records() RETURNS trigger
    LANGUAGE plpgsql
    AS $$ BEGIN
    -- Создаем запись аудитории
    INSERT INTO platform_audience (platform_id) VALUES (NEW.id);
    -- Создаем запись производительности
    INSERT INTO platform_performance (platform_id) VALUES (NEW.id);
    -- Создаем запись модерации
    INSERT INTO platform_moderation (platform_id) VALUES (NEW.id);
    -- Создаем запись верификации
    INSERT INTO platform_verification (platform_id) VALUES (NEW.id);
    -- Создаем запись форматов рекламы
    INSERT INTO platform_ad_formats (platform_id) VALUES (NEW.id);
    -- Создаем запись доступности
    INSERT INTO platform_availability (platform_id) VALUES (NEW.id);
    RETURN NEW;
END;
$$;


ALTER FUNCTION public.platform_create_related_records() OWNER TO postgres;

--
-- TOC entry 290 (class 1255 OID 17370)
-- Name: platforms_fts_trigger(); Type: FUNCTION; Schema: public; Owner: postgres
--

CREATE FUNCTION public.platforms_fts_trigger() RETURNS trigger
    LANGUAGE plpgsql
    AS $$ BEGIN
    NEW.fts_vector := to_tsvector('english', COALESCE(NEW.name, '') || ' ' || COALESCE(NEW.description, ''));
    RETURN NEW;
END;
$$;


ALTER FUNCTION public.platforms_fts_trigger() OWNER TO postgres;

--
-- TOC entry 310 (class 1255 OID 17872)
-- Name: release_hold_on_transaction_failure(); Type: FUNCTION; Schema: public; Owner: postgres
--

CREATE FUNCTION public.release_hold_on_transaction_failure() RETURNS trigger
    LANGUAGE plpgsql
    AS $$ BEGIN
    IF NEW.status IN ('failed', 'cancelled') AND OLD.status NOT IN ('failed', 'cancelled') 
       AND NEW.from_user_id IS NOT NULL THEN
        UPDATE user_finances 
        SET balance_on_hold = balance_on_hold - NEW.amount
        WHERE user_id = NEW.from_user_id;
    END IF;
    RETURN NEW;
END;
$$;


ALTER FUNCTION public.release_hold_on_transaction_failure() OWNER TO postgres;

--
-- TOC entry 288 (class 1255 OID 17616)
-- Name: set_campaign_completed_at(); Type: FUNCTION; Schema: public; Owner: postgres
--

CREATE FUNCTION public.set_campaign_completed_at() RETURNS trigger
    LANGUAGE plpgsql
    AS $$ BEGIN
    IF NEW.status = 'completed' AND OLD.status != 'completed' AND NEW.completed_at IS NULL THEN
        NEW.completed_at = CURRENT_TIMESTAMP;
    END IF;
    RETURN NEW;
END;
$$;


ALTER FUNCTION public.set_campaign_completed_at() OWNER TO postgres;

--
-- TOC entry 287 (class 1255 OID 17614)
-- Name: set_campaign_launched_at(); Type: FUNCTION; Schema: public; Owner: postgres
--

CREATE FUNCTION public.set_campaign_launched_at() RETURNS trigger
    LANGUAGE plpgsql
    AS $$ BEGIN
    IF NEW.status = 'active' AND OLD.status != 'active' AND NEW.launched_at IS NULL THEN
        NEW.launched_at = CURRENT_TIMESTAMP;
    END IF;
    RETURN NEW;
END;
$$;


ALTER FUNCTION public.set_campaign_launched_at() OWNER TO postgres;

--
-- TOC entry 295 (class 1255 OID 17372)
-- Name: set_platform_published_at(); Type: FUNCTION; Schema: public; Owner: postgres
--

CREATE FUNCTION public.set_platform_published_at() RETURNS trigger
    LANGUAGE plpgsql
    AS $$ BEGIN
    IF NEW.status = 'active' AND OLD.status != 'active' AND NEW.published_at IS NULL THEN
        NEW.published_at = CURRENT_TIMESTAMP;
    END IF;
    RETURN NEW;
END;
$$;


ALTER FUNCTION public.set_platform_published_at() OWNER TO postgres;

--
-- TOC entry 289 (class 1255 OID 17618)
-- Name: update_campaign_days_remaining(); Type: FUNCTION; Schema: public; Owner: postgres
--

CREATE FUNCTION public.update_campaign_days_remaining() RETURNS trigger
    LANGUAGE plpgsql
    AS $$ BEGIN
    NEW.days_remaining = CASE 
        WHEN CURRENT_DATE > NEW.end_date THEN 0
        WHEN CURRENT_DATE < NEW.start_date THEN NEW.end_date - NEW.start_date
        ELSE NEW.end_date - CURRENT_DATE
    END;
    RETURN NEW;
END;
$$;


ALTER FUNCTION public.update_campaign_days_remaining() OWNER TO postgres;

--
-- TOC entry 304 (class 1255 OID 17752)
-- Name: update_campaign_platform_counts(); Type: FUNCTION; Schema: public; Owner: postgres
--

CREATE FUNCTION public.update_campaign_platform_counts() RETURNS trigger
    LANGUAGE plpgsql
    AS $$ BEGIN
    -- Обновляем счетчики в campaign_performance
    UPDATE campaign_performance
    SET 
        total_platforms_count = (
            SELECT COUNT(*) FROM campaign_platforms WHERE campaign_id = NEW.campaign_id
        ),
        active_platforms_count = (
            SELECT COUNT(*) FROM campaign_platforms 
            WHERE campaign_id = NEW.campaign_id AND status = 'active'
        ),
        pending_platforms_count = (
            SELECT COUNT(*) FROM campaign_platforms 
            WHERE campaign_id = NEW.campaign_id AND status = 'pending'
        )
    WHERE campaign_id = NEW.campaign_id;
    -- Обновляем счетчики в platform_performance
    UPDATE platform_performance
    SET total_campaigns = total_campaigns + 1
    WHERE platform_id = NEW.platform_id;
    RETURN NEW;
END;
$$;


ALTER FUNCTION public.update_campaign_platform_counts() OWNER TO postgres;

--
-- TOC entry 306 (class 1255 OID 17756)
-- Name: update_campaign_platform_counts_on_delete(); Type: FUNCTION; Schema: public; Owner: postgres
--

CREATE FUNCTION public.update_campaign_platform_counts_on_delete() RETURNS trigger
    LANGUAGE plpgsql
    AS $$ BEGIN
    UPDATE campaign_performance
    SET 
        total_platforms_count = total_platforms_count - 1,
        active_platforms_count = active_platforms_count - CASE WHEN OLD.status = 'active' THEN 1 ELSE 0 END,
        pending_platforms_count = pending_platforms_count - CASE WHEN OLD.status = 'pending' THEN 1 ELSE 0 END
    WHERE campaign_id = OLD.campaign_id;
    UPDATE platform_performance
    SET 
        total_campaigns = total_campaigns - 1,
        active_campaigns_count = active_campaigns_count - CASE WHEN OLD.status = 'active' THEN 1 ELSE 0 END
    WHERE platform_id = OLD.platform_id;
    RETURN OLD;
END;
$$;


ALTER FUNCTION public.update_campaign_platform_counts_on_delete() OWNER TO postgres;

--
-- TOC entry 305 (class 1255 OID 17754)
-- Name: update_campaign_platform_counts_on_status_change(); Type: FUNCTION; Schema: public; Owner: postgres
--

CREATE FUNCTION public.update_campaign_platform_counts_on_status_change() RETURNS trigger
    LANGUAGE plpgsql
    AS $$ BEGIN
    IF OLD.status != NEW.status THEN
        -- Обновляем счетчики в campaign_performance
        UPDATE campaign_performance
        SET 
            active_platforms_count = (
                SELECT COUNT(*) FROM campaign_platforms 
                WHERE campaign_id = NEW.campaign_id AND status = 'active'
            ),
            pending_platforms_count = (
                SELECT COUNT(*) FROM campaign_platforms 
                WHERE campaign_id = NEW.campaign_id AND status = 'pending'
            )
        WHERE campaign_id = NEW.campaign_id;
            -- Обновляем счетчики в platforms
        UPDATE platform_performance
        SET active_campaigns_count = active_campaigns_count + 
            CASE 
                WHEN NEW.status = 'active' AND OLD.status != 'active' THEN 1
                WHEN NEW.status != 'active' AND OLD.status = 'active' THEN -1
                ELSE 0
            END
        WHERE platform_id = NEW.platform_id;
    END IF;
    RETURN NEW;
END;
$$;


ALTER FUNCTION public.update_campaign_platform_counts_on_status_change() OWNER TO postgres;

--
-- TOC entry 302 (class 1255 OID 17425)
-- Name: update_platform_price_range(); Type: FUNCTION; Schema: public; Owner: postgres
--

CREATE FUNCTION public.update_platform_price_range() RETURNS trigger
    LANGUAGE plpgsql
    AS $$ BEGIN
    NEW.price_range = CASE
        WHEN NEW.price_cpm < 5 OR NEW.price_flat_daily < 50 THEN 'low'
        WHEN NEW.price_cpm > 50 OR NEW.price_flat_daily > 500 THEN 'premium'
        WHEN NEW.price_cpm > 20 OR NEW.price_flat_daily > 200 THEN 'high'
        ELSE 'medium'
    END;
    RETURN NEW;
END;
$$;


ALTER FUNCTION public.update_platform_price_range() OWNER TO postgres;

--
-- TOC entry 313 (class 1255 OID 18002)
-- Name: update_platform_rating_on_review(); Type: FUNCTION; Schema: public; Owner: postgres
--

CREATE FUNCTION public.update_platform_rating_on_review() RETURNS trigger
    LANGUAGE plpgsql
    AS $$ BEGIN
    IF NEW.entity_type = 'platform' AND NEW.status = 'approved' THEN
        UPDATE platform_performance 
        SET rating = (
            SELECT AVG(rating) FROM reviews 
            WHERE entity_id = NEW.entity_id 
            AND entity_type = 'platform' 
            AND status = 'approved'
        ),
        total_reviews = total_reviews + 1
        WHERE platform_id = NEW.entity_id;
    END IF;
    RETURN NEW;
END;
$$;


ALTER FUNCTION public.update_platform_rating_on_review() OWNER TO postgres;

--
-- TOC entry 314 (class 1255 OID 18004)
-- Name: update_platform_rating_on_review_status_change(); Type: FUNCTION; Schema: public; Owner: postgres
--

CREATE FUNCTION public.update_platform_rating_on_review_status_change() RETURNS trigger
    LANGUAGE plpgsql
    AS $$ BEGIN
    IF NEW.entity_type = 'platform' AND OLD.status != 'approved' AND NEW.status = 'approved' THEN
        UPDATE platform_performance 
        SET rating = (
            SELECT AVG(rating) FROM reviews 
            WHERE entity_id = NEW.entity_id 
            AND entity_type = 'platform' 
            AND status = 'approved'
        ),
        total_reviews = (
            SELECT COUNT(*) FROM reviews 
            WHERE entity_id = NEW.entity_id 
            AND entity_type = 'platform' 
            AND status = 'approved'
        )
        WHERE platform_id = NEW.entity_id;
    END IF;
    RETURN NEW;
END;
$$;


ALTER FUNCTION public.update_platform_rating_on_review_status_change() OWNER TO postgres;

--
-- TOC entry 282 (class 1255 OID 16425)
-- Name: update_timestamp(); Type: FUNCTION; Schema: public; Owner: postgres
--

CREATE FUNCTION public.update_timestamp() RETURNS trigger
    LANGUAGE plpgsql
    AS $$ BEGIN
    NEW.updated_at = CURRENT_TIMESTAMP;
    RETURN NEW;
END;
$$;


ALTER FUNCTION public.update_timestamp() OWNER TO postgres;

--
-- TOC entry 308 (class 1255 OID 17868)
-- Name: update_user_balances_on_transaction_complete(); Type: FUNCTION; Schema: public; Owner: postgres
--

CREATE FUNCTION public.update_user_balances_on_transaction_complete() RETURNS trigger
    LANGUAGE plpgsql
    AS $$
DECLARE
    platform_fee DECIMAL(10,2);
BEGIN
    IF NEW.status = 'completed' AND OLD.status != 'completed' THEN
        -- Получаем комиссию платформы
        SELECT COALESCE(platform_fee_amount, 0) INTO platform_fee
        FROM transaction_details WHERE transaction_id = NEW.id;
            -- Списываем с отправителя
        IF NEW.from_user_id IS NOT NULL THEN
            UPDATE user_finances 
            SET balance = balance - NEW.amount,
                balance_on_hold = balance_on_hold - NEW.amount,
                total_spent = total_spent + NEW.amount,
                last_transaction_at = CURRENT_TIMESTAMP
            WHERE user_id = NEW.from_user_id;
        END IF;
            -- Начисляем получателю (с учетом комиссии)
        IF NEW.to_user_id IS NOT NULL THEN
            UPDATE user_finances 
            SET balance = balance + (NEW.amount - platform_fee),
                total_earned = total_earned + (NEW.amount - platform_fee),
                last_transaction_at = CURRENT_TIMESTAMP
            WHERE user_id = NEW.to_user_id;
        END IF;
            -- Обновляем статус обработки
        NEW.processed_at = CURRENT_TIMESTAMP;
    END IF;
    RETURN NEW;
END;
$$;


ALTER FUNCTION public.update_user_balances_on_transaction_complete() OWNER TO postgres;

--
-- TOC entry 283 (class 1255 OID 16427)
-- Name: update_user_login_stats(); Type: FUNCTION; Schema: public; Owner: postgres
--

CREATE FUNCTION public.update_user_login_stats() RETURNS trigger
    LANGUAGE plpgsql
    AS $$ BEGIN
    IF NEW.last_login_at IS DISTINCT FROM OLD.last_login_at THEN
        NEW.login_count = OLD.login_count + 1;
    END IF;
    RETURN NEW;
END;
$$;


ALTER FUNCTION public.update_user_login_stats() OWNER TO postgres;

--
-- TOC entry 322 (class 1255 OID 18086)
-- Name: user_create_related_records(); Type: FUNCTION; Schema: public; Owner: postgres
--

CREATE FUNCTION public.user_create_related_records() RETURNS trigger
    LANGUAGE plpgsql
    AS $$ BEGIN
    -- Создаем записи для всех связанных таблиц пользователя
    INSERT INTO user_profiles (user_id) VALUES (NEW.id);
    INSERT INTO user_finances (user_id) VALUES (NEW.id);
    INSERT INTO user_loyalty (user_id, referral_code) 
    VALUES (NEW.id, 'REF' || LPAD(NEW.id::TEXT, 8, '0'));
    RETURN NEW;
END;
$$;


ALTER FUNCTION public.user_create_related_records() OWNER TO postgres;

SET default_tablespace = '';

SET default_table_access_method = heap;

--
-- TOC entry 242 (class 1259 OID 17699)
-- Name: campaign_platforms; Type: TABLE; Schema: public; Owner: postgres
--

CREATE TABLE public.campaign_platforms (
    id integer NOT NULL,
    campaign_id integer NOT NULL,
    platform_id integer NOT NULL,
    status text DEFAULT 'pending'::text,
    start_date date NOT NULL,
    end_date date NOT NULL,
    actual_start_date date,
    actual_end_date date,
    agreed_price numeric(10,2) NOT NULL,
    pricing_model text NOT NULL,
    pricing_details text DEFAULT '{}'::text,
    currency text DEFAULT 'USD'::text,
    paid_amount numeric(10,2) DEFAULT 0,
    payment_status text DEFAULT 'pending'::text,
    impressions integer DEFAULT 0,
    clicks integer DEFAULT 0,
    conversions integer DEFAULT 0,
    spent_amount numeric(10,2) DEFAULT 0,
    ad_format text,
    ad_content text DEFAULT '{}'::text,
    targeting_settings text DEFAULT '{}'::text,
    platform_approved boolean DEFAULT false,
    platform_approved_at timestamp without time zone,
    platform_approved_by integer,
    rejection_reason text,
    notes text,
    created_at timestamp without time zone DEFAULT CURRENT_TIMESTAMP,
    updated_at timestamp without time zone DEFAULT CURRENT_TIMESTAMP,
    created_by integer NOT NULL,
    CONSTRAINT campaign_platforms_payment_status_check CHECK ((payment_status = ANY (ARRAY['pending'::text, 'partial'::text, 'paid'::text, 'refunded'::text]))),
    CONSTRAINT campaign_platforms_pricing_model_check CHECK ((pricing_model = ANY (ARRAY['cpm'::text, 'cpc'::text, 'cpa'::text, 'flat_rate'::text, 'hybrid'::text]))),
    CONSTRAINT campaign_platforms_status_check CHECK ((status = ANY (ARRAY['pending'::text, 'approved'::text, 'active'::text, 'paused'::text, 'completed'::text, 'cancelled'::text, 'rejected'::text])))
);


ALTER TABLE public.campaign_platforms OWNER TO postgres;

--
-- TOC entry 237 (class 1259 OID 17565)
-- Name: campaigns; Type: TABLE; Schema: public; Owner: postgres
--

CREATE TABLE public.campaigns (
    id integer NOT NULL,
    user_id integer NOT NULL,
    external_id text,
    external_system text,
    title text NOT NULL,
    description text,
    objective text,
    budget_total numeric(10,2) NOT NULL,
    budget_daily numeric(10,2),
    budget_spent numeric(10,2) DEFAULT 0.00,
    currency text DEFAULT 'USD'::text,
    start_date date NOT NULL,
    end_date date NOT NULL,
    status text DEFAULT 'draft'::text,
    approval_status text DEFAULT 'pending'::text,
    approval_notes text,
    approved_by integer,
    approved_at timestamp without time zone,
    visibility text DEFAULT 'public'::text,
    is_featured boolean DEFAULT false,
    featured_until timestamp without time zone,
    ai_generated boolean DEFAULT false,
    ai_generation_data text,
    quality_score numeric(3,2),
    completion_rate numeric(5,2) DEFAULT 0.00,
    is_test_campaign boolean DEFAULT false,
    requires_approval boolean DEFAULT true,
    sync_enabled boolean DEFAULT false,
    last_sync_at timestamp without time zone,
    sync_status text,
    created_at timestamp without time zone DEFAULT CURRENT_TIMESTAMP,
    updated_at timestamp without time zone DEFAULT CURRENT_TIMESTAMP,
    launched_at timestamp without time zone,
    completed_at timestamp without time zone,
    deleted_at timestamp without time zone,
    days_remaining integer,
    fts_vector tsvector,
    CONSTRAINT campaigns_approval_status_check CHECK ((approval_status = ANY (ARRAY['pending'::text, 'approved'::text, 'rejected'::text, 'requires_changes'::text]))),
    CONSTRAINT campaigns_currency_check CHECK ((currency = ANY (ARRAY['USD'::text, 'EUR'::text, 'RUB'::text, 'GBP'::text, 'CNY'::text, 'JPY'::text]))),
    CONSTRAINT campaigns_objective_check CHECK ((objective = ANY (ARRAY['brand_awareness'::text, 'traffic'::text, 'conversions'::text, 'engagement'::text, 'app_installs'::text, 'video_views'::text, 'lead_generation'::text]))),
    CONSTRAINT campaigns_quality_score_check CHECK (((quality_score >= 0.0) AND (quality_score <= 10.0))),
    CONSTRAINT campaigns_status_check CHECK ((status = ANY (ARRAY['draft'::text, 'pending_approval'::text, 'active'::text, 'paused'::text, 'completed'::text, 'rejected'::text, 'archived'::text]))),
    CONSTRAINT campaigns_visibility_check CHECK ((visibility = ANY (ARRAY['public'::text, 'private'::text, 'unlisted'::text])))
);


ALTER TABLE public.campaigns OWNER TO postgres;

--
-- TOC entry 5556 (class 0 OID 0)
-- Dependencies: 237
-- Name: TABLE campaigns; Type: COMMENT; Schema: public; Owner: postgres
--

COMMENT ON TABLE public.campaigns IS 'Рекламные кампании';


--
-- TOC entry 5557 (class 0 OID 0)
-- Dependencies: 237
-- Name: COLUMN campaigns.quality_score; Type: COMMENT; Schema: public; Owner: postgres
--

COMMENT ON COLUMN public.campaigns.quality_score IS 'Оценка качества кампании (0-10)';


--
-- TOC entry 229 (class 1259 OID 17374)
-- Name: platform_audience; Type: TABLE; Schema: public; Owner: postgres
--

CREATE TABLE public.platform_audience (
    platform_id integer NOT NULL,
    audience_size integer DEFAULT 0,
    audience_daily_active integer DEFAULT 0,
    audience_monthly_active integer DEFAULT 0,
    demographics_age text DEFAULT '{}'::text,
    demographics_gender text DEFAULT '{}'::text,
    demographics_location text DEFAULT '{}'::text,
    audience_interests text DEFAULT '[]'::text,
    audience_behaviors text DEFAULT '[]'::text,
    engagement_rate numeric(5,2),
    audience_quality_score numeric(3,2),
    audience_verified boolean DEFAULT false,
    verification_method text,
    verification_date timestamp without time zone,
    last_updated timestamp without time zone DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT platform_audience_audience_daily_active_check CHECK ((audience_daily_active >= 0)),
    CONSTRAINT platform_audience_audience_size_check CHECK ((audience_size >= 0))
);


ALTER TABLE public.platform_audience OWNER TO postgres;

--
-- TOC entry 228 (class 1259 OID 17344)
-- Name: platforms; Type: TABLE; Schema: public; Owner: postgres
--

CREATE TABLE public.platforms (
    id integer NOT NULL,
    user_id integer NOT NULL,
    name text NOT NULL,
    type text NOT NULL,
    subtype text,
    url text NOT NULL,
    description text,
    status text DEFAULT 'draft'::text,
    visibility text DEFAULT 'public'::text,
    primary_category text,
    language text DEFAULT 'en'::text,
    created_at timestamp without time zone DEFAULT CURRENT_TIMESTAMP,
    updated_at timestamp without time zone DEFAULT CURRENT_TIMESTAMP,
    published_at timestamp without time zone,
    deleted_at timestamp without time zone,
    fts_vector tsvector,
    CONSTRAINT platforms_status_check CHECK ((status = ANY (ARRAY['draft'::text, 'pending_review'::text, 'active'::text, 'paused'::text, 'suspended'::text, 'rejected'::text, 'archived'::text]))),
    CONSTRAINT platforms_type_check CHECK ((type = ANY (ARRAY['website'::text, 'telegram_channel'::text, 'telegram_group'::text, 'instagram'::text, 'youtube'::text, 'tiktok'::text, 'facebook'::text, 'vk'::text, 'email_newsletter'::text, 'mobile_app'::text, 'podcast'::text, 'other'::text]))),
    CONSTRAINT platforms_visibility_check CHECK ((visibility = ANY (ARRAY['public'::text, 'private'::text, 'unlisted'::text])))
);


ALTER TABLE public.platforms OWNER TO postgres;

--
-- TOC entry 5558 (class 0 OID 0)
-- Dependencies: 228
-- Name: TABLE platforms; Type: COMMENT; Schema: public; Owner: postgres
--

COMMENT ON TABLE public.platforms IS 'Рекламные площадки пользователей';


--
-- TOC entry 5559 (class 0 OID 0)
-- Dependencies: 228
-- Name: COLUMN platforms.fts_vector; Type: COMMENT; Schema: public; Owner: postgres
--

COMMENT ON COLUMN public.platforms.fts_vector IS 'Полнотекстовый поисковый вектор';


--
-- TOC entry 219 (class 1259 OID 16400)
-- Name: users; Type: TABLE; Schema: public; Owner: postgres
--

CREATE TABLE public.users (
    id integer NOT NULL,
    username text NOT NULL,
    email text NOT NULL,
    email_verified boolean DEFAULT false,
    password_hash text NOT NULL,
    two_factor_enabled boolean DEFAULT false,
    two_factor_secret text,
    is_admin integer DEFAULT 0,
    is_moderator integer DEFAULT 0,
    status text DEFAULT 'active'::text,
    banned_until timestamp without time zone,
    ban_reason text,
    last_login_at timestamp without time zone,
    login_count integer DEFAULT 0,
    created_at timestamp without time zone DEFAULT CURRENT_TIMESTAMP,
    updated_at timestamp without time zone DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT users_status_check CHECK ((status = ANY (ARRAY['active'::text, 'suspended'::text, 'banned'::text])))
);


ALTER TABLE public.users OWNER TO postgres;

--
-- TOC entry 5560 (class 0 OID 0)
-- Dependencies: 219
-- Name: TABLE users; Type: COMMENT; Schema: public; Owner: postgres
--

COMMENT ON TABLE public.users IS 'Основная таблица пользователей системы';


--
-- TOC entry 5561 (class 0 OID 0)
-- Dependencies: 219
-- Name: COLUMN users.two_factor_secret; Type: COMMENT; Schema: public; Owner: postgres
--

COMMENT ON COLUMN public.users.two_factor_secret IS 'Секрет для 2FA (зашифрован)';


--
-- TOC entry 260 (class 1259 OID 18049)
-- Name: active_campaign_placements; Type: VIEW; Schema: public; Owner: postgres
--

CREATE VIEW public.active_campaign_placements AS
 SELECT cp.id,
    cp.campaign_id,
    cp.platform_id,
    cp.status,
    cp.start_date,
    cp.end_date,
    cp.actual_start_date,
    cp.actual_end_date,
    cp.agreed_price,
    cp.pricing_model,
    cp.pricing_details,
    cp.currency,
    cp.paid_amount,
    cp.payment_status,
    cp.impressions,
    cp.clicks,
    cp.conversions,
    cp.spent_amount,
    cp.ad_format,
    cp.ad_content,
    cp.targeting_settings,
    cp.platform_approved,
    cp.platform_approved_at,
    cp.platform_approved_by,
    cp.rejection_reason,
    cp.notes,
    cp.created_at,
    cp.updated_at,
    cp.created_by,
    c.title AS campaign_title,
    c.budget_total AS campaign_budget,
    c.status AS campaign_status,
    p.name AS platform_name,
    p.type AS platform_type,
    p.url AS platform_url,
    pa.audience_size AS platform_audience,
    u1.username AS advertiser_username,
    u2.username AS platform_owner_username
   FROM (((((public.campaign_platforms cp
     JOIN public.campaigns c ON ((cp.campaign_id = c.id)))
     JOIN public.platforms p ON ((cp.platform_id = p.id)))
     LEFT JOIN public.platform_audience pa ON ((p.id = pa.platform_id)))
     JOIN public.users u1 ON ((c.user_id = u1.id)))
     JOIN public.users u2 ON ((p.user_id = u2.id)))
  WHERE ((cp.status = 'active'::text) AND ((CURRENT_DATE >= cp.start_date) AND (CURRENT_DATE <= cp.end_date)));


ALTER VIEW public.active_campaign_placements OWNER TO postgres;

--
-- TOC entry 240 (class 1259 OID 17670)
-- Name: campaign_performance; Type: TABLE; Schema: public; Owner: postgres
--

CREATE TABLE public.campaign_performance (
    campaign_id integer NOT NULL,
    impressions_total integer DEFAULT 0,
    clicks_total integer DEFAULT 0,
    conversions_total integer DEFAULT 0,
    cost_per_click numeric(10,4) DEFAULT 0,
    cost_per_conversion numeric(10,2) DEFAULT 0,
    revenue_generated numeric(10,2) DEFAULT 0,
    conversion_tracking_enabled boolean DEFAULT false,
    conversion_tracking_code text,
    tracking_pixel_url text,
    conversion_goal text,
    conversion_value numeric(10,2),
    analytics_dashboard_url text,
    performance_metrics text DEFAULT '{}'::text,
    metrics_history text DEFAULT '[]'::text,
    best_performing_creative text,
    best_performing_platform text,
    total_platforms_count integer DEFAULT 0,
    active_platforms_count integer DEFAULT 0,
    pending_platforms_count integer DEFAULT 0,
    last_updated timestamp without time zone DEFAULT CURRENT_TIMESTAMP
);


ALTER TABLE public.campaign_performance OWNER TO postgres;

--
-- TOC entry 244 (class 1259 OID 17789)
-- Name: campaign_targeting; Type: TABLE; Schema: public; Owner: postgres
--

CREATE TABLE public.campaign_targeting (
    campaign_id integer NOT NULL,
    tags text DEFAULT '[]'::text,
    primary_tag text,
    target_interests text DEFAULT '[]'::text,
    target_audience text DEFAULT '{}'::text,
    target_age_range text DEFAULT '{}'::text,
    target_gender text DEFAULT 'all'::text,
    target_locations text DEFAULT '[]'::text,
    excluded_locations text DEFAULT '[]'::text,
    language_targeting text DEFAULT '[]'::text,
    device_targeting text DEFAULT '[]'::text,
    os_targeting text DEFAULT '[]'::text,
    browser_targeting text DEFAULT '[]'::text,
    behavioral_targeting text DEFAULT '{}'::text,
    retargeting_enabled boolean DEFAULT false,
    retargeting_settings text DEFAULT '{}'::text,
    brand_safety_enabled boolean DEFAULT true,
    blocked_categories text DEFAULT '[]'::text,
    blocked_domains text DEFAULT '[]'::text,
    content_category text,
    created_at timestamp without time zone DEFAULT CURRENT_TIMESTAMP,
    updated_at timestamp without time zone DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT campaign_targeting_target_gender_check CHECK ((target_gender = ANY (ARRAY['all'::text, 'male'::text, 'female'::text, 'other'::text])))
);


ALTER TABLE public.campaign_targeting OWNER TO postgres;

--
-- TOC entry 261 (class 1259 OID 18054)
-- Name: active_campaigns_with_metrics; Type: VIEW; Schema: public; Owner: postgres
--

CREATE VIEW public.active_campaigns_with_metrics AS
 SELECT c.id,
    c.title,
    c.user_id,
    c.budget_total,
    c.budget_spent,
    c.start_date,
    c.end_date,
    c.status,
    c.quality_score,
    cp.impressions_total,
    cp.clicks_total,
    cp.conversions_total,
    cp.active_platforms_count,
    round((((cp.clicks_total)::numeric / (NULLIF(cp.impressions_total, 0))::numeric) * (100)::numeric), 2) AS ctr,
    round((((cp.conversions_total)::numeric / (NULLIF(cp.clicks_total, 0))::numeric) * (100)::numeric), 2) AS conversion_rate,
    ct.primary_tag,
    ct.tags
   FROM ((public.campaigns c
     LEFT JOIN public.campaign_performance cp ON ((c.id = cp.campaign_id)))
     LEFT JOIN public.campaign_targeting ct ON ((c.id = ct.campaign_id)))
  WHERE ((c.status = 'active'::text) AND (c.deleted_at IS NULL) AND ((CURRENT_DATE >= c.start_date) AND (CURRENT_DATE <= c.end_date)));


ALTER VIEW public.active_campaigns_with_metrics OWNER TO postgres;

--
-- TOC entry 221 (class 1259 OID 16450)
-- Name: user_finances; Type: TABLE; Schema: public; Owner: postgres
--

CREATE TABLE public.user_finances (
    user_id integer NOT NULL,
    balance numeric(10,2) DEFAULT 0.00,
    balance_on_hold numeric(10,2) DEFAULT 0.00,
    total_earned numeric(10,2) DEFAULT 0.00,
    total_spent numeric(10,2) DEFAULT 0.00,
    total_withdrawn numeric(10,2) DEFAULT 0.00,
    subscription_plan text DEFAULT 'free'::text,
    subscription_expires_at timestamp without time zone,
    subscription_auto_renew boolean DEFAULT true,
    last_transaction_at timestamp without time zone,
    updated_at timestamp without time zone DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT user_finances_subscription_plan_check CHECK ((subscription_plan = ANY (ARRAY['free'::text, 'standard'::text, 'premium'::text])))
);


ALTER TABLE public.user_finances OWNER TO postgres;

--
-- TOC entry 262 (class 1259 OID 18059)
-- Name: active_subscriptions; Type: VIEW; Schema: public; Owner: postgres
--

CREATE VIEW public.active_subscriptions AS
 SELECT u.id,
    u.username,
    u.email,
    uf.subscription_plan,
    uf.subscription_expires_at,
        CASE
            WHEN (uf.subscription_expires_at > CURRENT_TIMESTAMP) THEN 1
            ELSE 0
        END AS is_active
   FROM (public.users u
     JOIN public.user_finances uf ON ((u.id = uf.user_id)))
  WHERE (uf.subscription_plan <> 'free'::text);


ALTER VIEW public.active_subscriptions OWNER TO postgres;

--
-- TOC entry 233 (class 1259 OID 17488)
-- Name: platform_moderation; Type: TABLE; Schema: public; Owner: postgres
--

CREATE TABLE public.platform_moderation (
    platform_id integer NOT NULL,
    moderation_status text DEFAULT 'pending'::text,
    moderation_priority text DEFAULT 'normal'::text,
    moderation_score numeric(3,2),
    moderation_flags text DEFAULT '[]'::text,
    content_issues text DEFAULT '[]'::text,
    compliance_issues text DEFAULT '[]'::text,
    moderation_history text DEFAULT '[]'::text,
    total_reports integer DEFAULT 0,
    last_reported_at timestamp without time zone,
    moderated_by integer,
    moderated_at timestamp without time zone,
    moderation_notes text,
    next_review_date date,
    CONSTRAINT platform_moderation_moderation_priority_check CHECK ((moderation_priority = ANY (ARRAY['low'::text, 'normal'::text, 'high'::text, 'urgent'::text]))),
    CONSTRAINT platform_moderation_moderation_status_check CHECK ((moderation_status = ANY (ARRAY['pending'::text, 'in_review'::text, 'approved'::text, 'rejected'::text, 'requires_changes'::text])))
);


ALTER TABLE public.platform_moderation OWNER TO postgres;

--
-- TOC entry 232 (class 1259 OID 17457)
-- Name: platform_performance; Type: TABLE; Schema: public; Owner: postgres
--

CREATE TABLE public.platform_performance (
    platform_id integer NOT NULL,
    total_impressions integer DEFAULT 0,
    total_clicks integer DEFAULT 0,
    total_conversions integer DEFAULT 0,
    total_revenue numeric(10,2) DEFAULT 0,
    avg_ctr numeric(5,2),
    avg_conversion_rate numeric(5,2),
    avg_engagement_rate numeric(5,2),
    quality_score numeric(3,2) DEFAULT 5.0,
    trust_score numeric(3,2) DEFAULT 5.0,
    performance_score numeric(3,2) DEFAULT 5.0,
    rating numeric(2,1) DEFAULT 0.0,
    total_reviews integer DEFAULT 0,
    total_campaigns integer DEFAULT 0,
    active_campaigns_count integer DEFAULT 0,
    best_performing_month text,
    worst_performing_month text,
    performance_trend text DEFAULT 'stable'::text,
    last_calculated_at timestamp without time zone DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT platform_performance_rating_check CHECK (((rating >= 0.0) AND (rating <= 5.0)))
);


ALTER TABLE public.platform_performance OWNER TO postgres;

--
-- TOC entry 231 (class 1259 OID 17427)
-- Name: platform_verification; Type: TABLE; Schema: public; Owner: postgres
--

CREATE TABLE public.platform_verification (
    platform_id integer NOT NULL,
    verification_status text DEFAULT 'unverified'::text,
    verification_level integer DEFAULT 0,
    ownership_verified boolean DEFAULT false,
    analytics_verified boolean DEFAULT false,
    audience_verified boolean DEFAULT false,
    payment_verified boolean DEFAULT false,
    verification_methods text DEFAULT '[]'::text,
    verification_data text DEFAULT '{}'::text,
    verification_code text,
    verification_attempts integer DEFAULT 0,
    last_verification_at timestamp without time zone,
    verified_by integer,
    expires_at timestamp without time zone,
    verification_documents text DEFAULT '[]'::text,
    CONSTRAINT platform_verification_verification_status_check CHECK ((verification_status = ANY (ARRAY['unverified'::text, 'pending'::text, 'verified'::text, 'failed'::text, 'expired'::text])))
);


ALTER TABLE public.platform_verification OWNER TO postgres;

--
-- TOC entry 263 (class 1259 OID 18064)
-- Name: active_verified_platforms; Type: VIEW; Schema: public; Owner: postgres
--

CREATE VIEW public.active_verified_platforms AS
 SELECT p.id,
    p.user_id,
    p.name,
    p.type,
    p.subtype,
    p.url,
    p.description,
    p.status,
    p.visibility,
    p.primary_category,
    p.language,
    p.created_at,
    p.updated_at,
    p.published_at,
    p.deleted_at,
    p.fts_vector,
    pa.audience_size,
    pa.engagement_rate,
    pv.verification_status,
    pv.verification_level,
    pm.moderation_status,
    pp.rating,
    pp.quality_score,
    pp.trust_score,
    u.username AS owner_username,
    u.email AS owner_email,
    ( SELECT count(*) AS count
           FROM public.campaign_platforms cp
          WHERE (cp.platform_id = p.id)) AS total_bookings
   FROM (((((public.platforms p
     JOIN public.users u ON ((p.user_id = u.id)))
     LEFT JOIN public.platform_audience pa ON ((p.id = pa.platform_id)))
     LEFT JOIN public.platform_verification pv ON ((p.id = pv.platform_id)))
     LEFT JOIN public.platform_moderation pm ON ((p.id = pm.platform_id)))
     LEFT JOIN public.platform_performance pp ON ((p.id = pp.platform_id)))
  WHERE ((p.status = 'active'::text) AND (pm.moderation_status = 'approved'::text) AND (p.deleted_at IS NULL) AND (pv.verification_status = 'verified'::text));


ALTER VIEW public.active_verified_platforms OWNER TO postgres;

--
-- TOC entry 257 (class 1259 OID 18007)
-- Name: audit_log; Type: TABLE; Schema: public; Owner: postgres
--

CREATE TABLE public.audit_log (
    id integer NOT NULL,
    user_id integer,
    action text NOT NULL,
    entity_type text NOT NULL,
    entity_id integer,
    old_values text,
    new_values text,
    ip_address text,
    user_agent text,
    session_id text,
    created_at timestamp without time zone DEFAULT CURRENT_TIMESTAMP
);


ALTER TABLE public.audit_log OWNER TO postgres;

--
-- TOC entry 256 (class 1259 OID 18006)
-- Name: audit_log_id_seq; Type: SEQUENCE; Schema: public; Owner: postgres
--

CREATE SEQUENCE public.audit_log_id_seq
    AS integer
    START WITH 1
    INCREMENT BY 1
    NO MINVALUE
    NO MAXVALUE
    CACHE 1;


ALTER SEQUENCE public.audit_log_id_seq OWNER TO postgres;

--
-- TOC entry 5562 (class 0 OID 0)
-- Dependencies: 256
-- Name: audit_log_id_seq; Type: SEQUENCE OWNED BY; Schema: public; Owner: postgres
--

ALTER SEQUENCE public.audit_log_id_seq OWNED BY public.audit_log.id;


--
-- TOC entry 238 (class 1259 OID 17620)
-- Name: campaign_creatives; Type: TABLE; Schema: public; Owner: postgres
--

CREATE TABLE public.campaign_creatives (
    campaign_id integer NOT NULL,
    creative_assets text DEFAULT '[]'::text,
    creative_rotation text DEFAULT 'even'::text,
    landing_url text,
    utm_parameters text DEFAULT '{}'::text,
    deep_links text DEFAULT '{}'::text,
    ab_testing_enabled boolean DEFAULT false,
    ab_variants text DEFAULT '[]'::text,
    ab_winner_variant text,
    ab_confidence_level numeric(5,2),
    ab_test_end_date date,
    ad_formats text DEFAULT '[]'::text,
    video_settings text DEFAULT '{}'::text,
    created_at timestamp without time zone DEFAULT CURRENT_TIMESTAMP,
    updated_at timestamp without time zone DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT campaign_creatives_creative_rotation_check CHECK ((creative_rotation = ANY (ARRAY['even'::text, 'optimized'::text, 'sequential'::text])))
);


ALTER TABLE public.campaign_creatives OWNER TO postgres;

--
-- TOC entry 239 (class 1259 OID 17644)
-- Name: campaign_optimization; Type: TABLE; Schema: public; Owner: postgres
--

CREATE TABLE public.campaign_optimization (
    campaign_id integer NOT NULL,
    auto_optimization_enabled boolean DEFAULT false,
    optimization_goal text,
    bid_strategy text DEFAULT 'manual'::text,
    bid_amount numeric(10,4),
    target_cpa numeric(10,2),
    target_roas numeric(5,2),
    optimization_rules text DEFAULT '[]'::text,
    ml_optimization_enabled boolean DEFAULT false,
    ml_model_version text,
    optimization_history text DEFAULT '[]'::text,
    last_optimization_at timestamp without time zone,
    ai_recommendations text DEFAULT '[]'::text,
    recommendations_applied text DEFAULT '[]'::text,
    created_at timestamp without time zone DEFAULT CURRENT_TIMESTAMP,
    updated_at timestamp without time zone DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT campaign_optimization_bid_strategy_check CHECK ((bid_strategy = ANY (ARRAY['manual'::text, 'auto_lowest_cost'::text, 'auto_target_cost'::text, 'maximize_conversions'::text, 'target_roas'::text]))),
    CONSTRAINT campaign_optimization_optimization_goal_check CHECK ((optimization_goal = ANY (ARRAY['clicks'::text, 'conversions'::text, 'impressions'::text, 'reach'::text, 'engagement'::text, 'video_views'::text])))
);


ALTER TABLE public.campaign_optimization OWNER TO postgres;

--
-- TOC entry 241 (class 1259 OID 17698)
-- Name: campaign_platforms_id_seq; Type: SEQUENCE; Schema: public; Owner: postgres
--

CREATE SEQUENCE public.campaign_platforms_id_seq
    AS integer
    START WITH 1
    INCREMENT BY 1
    NO MINVALUE
    NO MAXVALUE
    CACHE 1;


ALTER SEQUENCE public.campaign_platforms_id_seq OWNER TO postgres;

--
-- TOC entry 5563 (class 0 OID 0)
-- Dependencies: 241
-- Name: campaign_platforms_id_seq; Type: SEQUENCE OWNED BY; Schema: public; Owner: postgres
--

ALTER SEQUENCE public.campaign_platforms_id_seq OWNED BY public.campaign_platforms.id;


--
-- TOC entry 243 (class 1259 OID 17758)
-- Name: campaign_scheduling; Type: TABLE; Schema: public; Owner: postgres
--

CREATE TABLE public.campaign_scheduling (
    campaign_id integer NOT NULL,
    schedule_type text DEFAULT 'continuous'::text,
    schedule_settings text DEFAULT '{}'::text,
    frequency_cap_enabled boolean DEFAULT false,
    frequency_cap_amount integer,
    frequency_cap_period text,
    auto_start boolean DEFAULT false,
    auto_stop boolean DEFAULT false,
    auto_renew boolean DEFAULT false,
    renewal_budget numeric(10,2),
    renewal_period text,
    pause_conditions text DEFAULT '{}'::text,
    resume_conditions text DEFAULT '{}'::text,
    report_schedule text DEFAULT 'weekly'::text,
    report_recipients text DEFAULT '[]'::text,
    last_report_sent_at timestamp without time zone,
    created_at timestamp without time zone DEFAULT CURRENT_TIMESTAMP,
    updated_at timestamp without time zone DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT campaign_scheduling_frequency_cap_period_check CHECK ((frequency_cap_period = ANY (ARRAY['hour'::text, 'day'::text, 'week'::text, 'month'::text]))),
    CONSTRAINT campaign_scheduling_renewal_period_check CHECK ((renewal_period = ANY (ARRAY['daily'::text, 'weekly'::text, 'monthly'::text]))),
    CONSTRAINT campaign_scheduling_report_schedule_check CHECK ((report_schedule = ANY (ARRAY['none'::text, 'daily'::text, 'weekly'::text, 'monthly'::text]))),
    CONSTRAINT campaign_scheduling_schedule_type_check CHECK ((schedule_type = ANY (ARRAY['continuous'::text, 'dayparting'::text, 'custom'::text])))
);


ALTER TABLE public.campaign_scheduling OWNER TO postgres;

--
-- TOC entry 267 (class 1259 OID 18096)
-- Name: campaign_tags; Type: TABLE; Schema: public; Owner: postgres
--

CREATE TABLE public.campaign_tags (
    campaign_id integer NOT NULL,
    tag_id integer NOT NULL,
    relevance_score numeric(3,2) DEFAULT 1.00,
    added_by text,
    added_at timestamp without time zone DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT campaign_tags_added_by_check CHECK ((added_by = ANY (ARRAY['user'::text, 'ai'::text, 'moderator'::text])))
);


ALTER TABLE public.campaign_tags OWNER TO postgres;

--
-- TOC entry 236 (class 1259 OID 17564)
-- Name: campaigns_id_seq; Type: SEQUENCE; Schema: public; Owner: postgres
--

CREATE SEQUENCE public.campaigns_id_seq
    AS integer
    START WITH 1
    INCREMENT BY 1
    NO MINVALUE
    NO MAXVALUE
    CACHE 1;


ALTER SEQUENCE public.campaigns_id_seq OWNER TO postgres;

--
-- TOC entry 5564 (class 0 OID 0)
-- Dependencies: 236
-- Name: campaigns_id_seq; Type: SEQUENCE OWNED BY; Schema: public; Owner: postgres
--

ALTER SEQUENCE public.campaigns_id_seq OWNED BY public.campaigns.id;


--
-- TOC entry 264 (class 1259 OID 18069)
-- Name: campaigns_pending_moderation; Type: VIEW; Schema: public; Owner: postgres
--

CREATE VIEW public.campaigns_pending_moderation AS
 SELECT c.id,
    c.title,
    c.user_id,
    c.created_at,
    c.budget_total,
    c.start_date,
    c.end_date,
    ct.primary_tag,
    ct.target_audience,
    cc.landing_url,
    u.username,
    u.email
   FROM (((public.campaigns c
     LEFT JOIN public.campaign_targeting ct ON ((c.id = ct.campaign_id)))
     LEFT JOIN public.campaign_creatives cc ON ((c.id = cc.campaign_id)))
     LEFT JOIN public.users u ON ((c.user_id = u.id)))
  WHERE ((c.approval_status = 'pending'::text) AND (c.deleted_at IS NULL))
  ORDER BY c.created_at;


ALTER VIEW public.campaigns_pending_moderation OWNER TO postgres;

--
-- TOC entry 259 (class 1259 OID 18026)
-- Name: migrations; Type: TABLE; Schema: public; Owner: postgres
--

CREATE TABLE public.migrations (
    id integer NOT NULL,
    filename text NOT NULL,
    executed_at timestamp without time zone DEFAULT CURRENT_TIMESTAMP
);


ALTER TABLE public.migrations OWNER TO postgres;

--
-- TOC entry 258 (class 1259 OID 18025)
-- Name: migrations_id_seq; Type: SEQUENCE; Schema: public; Owner: postgres
--

CREATE SEQUENCE public.migrations_id_seq
    AS integer
    START WITH 1
    INCREMENT BY 1
    NO MINVALUE
    NO MAXVALUE
    CACHE 1;


ALTER SEQUENCE public.migrations_id_seq OWNER TO postgres;

--
-- TOC entry 5565 (class 0 OID 0)
-- Dependencies: 258
-- Name: migrations_id_seq; Type: SEQUENCE OWNED BY; Schema: public; Owner: postgres
--

ALTER SEQUENCE public.migrations_id_seq OWNED BY public.migrations.id;


--
-- TOC entry 253 (class 1259 OID 17956)
-- Name: notifications; Type: TABLE; Schema: public; Owner: postgres
--

CREATE TABLE public.notifications (
    id integer NOT NULL,
    user_id integer NOT NULL,
    type text NOT NULL,
    channel text DEFAULT 'in_app'::text,
    title text NOT NULL,
    message text NOT NULL,
    action_url text,
    status text DEFAULT 'pending'::text,
    priority text DEFAULT 'normal'::text,
    data text DEFAULT '{}'::text,
    created_at timestamp without time zone DEFAULT CURRENT_TIMESTAMP,
    sent_at timestamp without time zone,
    read_at timestamp without time zone,
    expires_at timestamp without time zone,
    CONSTRAINT notifications_channel_check CHECK ((channel = ANY (ARRAY['in_app'::text, 'email'::text, 'sms'::text, 'push'::text]))),
    CONSTRAINT notifications_priority_check CHECK ((priority = ANY (ARRAY['low'::text, 'normal'::text, 'high'::text, 'urgent'::text]))),
    CONSTRAINT notifications_status_check CHECK ((status = ANY (ARRAY['pending'::text, 'sent'::text, 'delivered'::text, 'read'::text, 'failed'::text])))
);


ALTER TABLE public.notifications OWNER TO postgres;

--
-- TOC entry 5566 (class 0 OID 0)
-- Dependencies: 253
-- Name: TABLE notifications; Type: COMMENT; Schema: public; Owner: postgres
--

COMMENT ON TABLE public.notifications IS 'Уведомления пользователей';


--
-- TOC entry 252 (class 1259 OID 17955)
-- Name: notifications_id_seq; Type: SEQUENCE; Schema: public; Owner: postgres
--

CREATE SEQUENCE public.notifications_id_seq
    AS integer
    START WITH 1
    INCREMENT BY 1
    NO MINVALUE
    NO MAXVALUE
    CACHE 1;


ALTER SEQUENCE public.notifications_id_seq OWNER TO postgres;

--
-- TOC entry 5567 (class 0 OID 0)
-- Dependencies: 252
-- Name: notifications_id_seq; Type: SEQUENCE OWNED BY; Schema: public; Owner: postgres
--

ALTER SEQUENCE public.notifications_id_seq OWNED BY public.notifications.id;


--
-- TOC entry 234 (class 1259 OID 17516)
-- Name: platform_ad_formats; Type: TABLE; Schema: public; Owner: postgres
--

CREATE TABLE public.platform_ad_formats (
    platform_id integer NOT NULL,
    supports_banner boolean DEFAULT false,
    supports_native boolean DEFAULT false,
    supports_video boolean DEFAULT false,
    supports_carousel boolean DEFAULT false,
    supports_stories boolean DEFAULT false,
    supports_audio boolean DEFAULT false,
    banner_specs text DEFAULT '{}'::text,
    video_specs text DEFAULT '{}'::text,
    native_specs text DEFAULT '{}'::text,
    content_restrictions text DEFAULT '[]'::text,
    prohibited_industries text DEFAULT '[]'::text,
    creative_guidelines_url text,
    requires_approval boolean DEFAULT true,
    approval_time_hours integer DEFAULT 24,
    updated_at timestamp without time zone DEFAULT CURRENT_TIMESTAMP
);


ALTER TABLE public.platform_ad_formats OWNER TO postgres;

--
-- TOC entry 235 (class 1259 OID 17542)
-- Name: platform_availability; Type: TABLE; Schema: public; Owner: postgres
--

CREATE TABLE public.platform_availability (
    platform_id integer NOT NULL,
    availability_type text DEFAULT 'always'::text,
    availability_schedule text DEFAULT '{}'::text,
    timezone text DEFAULT 'UTC'::text,
    advance_booking_days integer DEFAULT 1,
    max_booking_duration_days integer,
    blackout_dates text DEFAULT '[]'::text,
    booked_dates text DEFAULT '[]'::text,
    auto_approve_bookings boolean DEFAULT false,
    instant_booking_enabled boolean DEFAULT false,
    updated_at timestamp without time zone DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT platform_availability_availability_type_check CHECK ((availability_type = ANY (ARRAY['always'::text, 'scheduled'::text, 'seasonal'::text])))
);


ALTER TABLE public.platform_availability OWNER TO postgres;

--
-- TOC entry 230 (class 1259 OID 17400)
-- Name: platform_pricing; Type: TABLE; Schema: public; Owner: postgres
--

CREATE TABLE public.platform_pricing (
    platform_id integer NOT NULL,
    pricing_model text NOT NULL,
    currency text DEFAULT 'USD'::text,
    price_cpm numeric(10,2),
    price_cpc numeric(10,2),
    price_cpa numeric(10,2),
    price_flat_daily numeric(10,2),
    price_flat_weekly numeric(10,2),
    price_flat_monthly numeric(10,2),
    minimum_budget numeric(10,2) DEFAULT 0,
    minimum_duration_days integer DEFAULT 1,
    price_negotiable boolean DEFAULT false,
    bulk_discount_rates text DEFAULT '{}'::text,
    seasonal_pricing text DEFAULT '{}'::text,
    price_range text DEFAULT 'medium'::text,
    updated_at timestamp without time zone DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT platform_pricing_currency_check CHECK ((currency = ANY (ARRAY['USD'::text, 'EUR'::text, 'RUB'::text, 'GBP'::text]))),
    CONSTRAINT platform_pricing_price_range_check CHECK ((price_range = ANY (ARRAY['low'::text, 'medium'::text, 'high'::text, 'premium'::text]))),
    CONSTRAINT platform_pricing_pricing_model_check CHECK ((pricing_model = ANY (ARRAY['cpm'::text, 'cpc'::text, 'cpa'::text, 'flat_rate'::text, 'hybrid'::text])))
);


ALTER TABLE public.platform_pricing OWNER TO postgres;

--
-- TOC entry 265 (class 1259 OID 18074)
-- Name: platform_statistics; Type: VIEW; Schema: public; Owner: postgres
--

CREATE VIEW public.platform_statistics AS
 SELECT count(DISTINCT p.id) AS total_platforms,
    count(DISTINCT
        CASE
            WHEN (p.status = 'active'::text) THEN p.id
            ELSE NULL::integer
        END) AS active_platforms,
    count(DISTINCT
        CASE
            WHEN (pv.verification_status = 'verified'::text) THEN p.id
            ELSE NULL::integer
        END) AS verified_platforms,
    avg(pp.rating) AS average_rating,
    avg(pp.quality_score) AS average_quality_score,
    avg(pp.trust_score) AS average_trust_score,
    sum(pa.audience_size) AS total_audience_reach,
    sum(pp.total_revenue) AS total_platform_revenue
   FROM (((public.platforms p
     LEFT JOIN public.platform_verification pv ON ((p.id = pv.platform_id)))
     LEFT JOIN public.platform_performance pp ON ((p.id = pp.platform_id)))
     LEFT JOIN public.platform_audience pa ON ((p.id = pa.platform_id)))
  WHERE (p.deleted_at IS NULL);


ALTER VIEW public.platform_statistics OWNER TO postgres;

--
-- TOC entry 251 (class 1259 OID 17931)
-- Name: platform_tags; Type: TABLE; Schema: public; Owner: postgres
--

CREATE TABLE public.platform_tags (
    platform_id integer NOT NULL,
    tag_id integer NOT NULL,
    relevance_score numeric(3,2) DEFAULT 1.00,
    added_by text,
    added_at timestamp without time zone DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT platform_tags_added_by_check CHECK ((added_by = ANY (ARRAY['user'::text, 'ai'::text, 'moderator'::text])))
);


ALTER TABLE public.platform_tags OWNER TO postgres;

--
-- TOC entry 227 (class 1259 OID 17343)
-- Name: platforms_id_seq; Type: SEQUENCE; Schema: public; Owner: postgres
--

CREATE SEQUENCE public.platforms_id_seq
    AS integer
    START WITH 1
    INCREMENT BY 1
    NO MINVALUE
    NO MAXVALUE
    CACHE 1;


ALTER SEQUENCE public.platforms_id_seq OWNER TO postgres;

--
-- TOC entry 5568 (class 0 OID 0)
-- Dependencies: 227
-- Name: platforms_id_seq; Type: SEQUENCE OWNED BY; Schema: public; Owner: postgres
--

ALTER SEQUENCE public.platforms_id_seq OWNED BY public.platforms.id;


--
-- TOC entry 255 (class 1259 OID 17980)
-- Name: reviews; Type: TABLE; Schema: public; Owner: postgres
--

CREATE TABLE public.reviews (
    id integer NOT NULL,
    reviewer_id integer NOT NULL,
    entity_type text NOT NULL,
    entity_id integer NOT NULL,
    rating integer NOT NULL,
    title text,
    content text,
    status text DEFAULT 'pending'::text,
    is_verified_purchase boolean DEFAULT false,
    created_at timestamp without time zone DEFAULT CURRENT_TIMESTAMP,
    updated_at timestamp without time zone DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT reviews_entity_type_check CHECK ((entity_type = ANY (ARRAY['platform'::text, 'campaign'::text, 'user'::text]))),
    CONSTRAINT reviews_rating_check CHECK (((rating >= 1) AND (rating <= 5))),
    CONSTRAINT reviews_status_check CHECK ((status = ANY (ARRAY['pending'::text, 'approved'::text, 'rejected'::text, 'hidden'::text])))
);


ALTER TABLE public.reviews OWNER TO postgres;

--
-- TOC entry 254 (class 1259 OID 17979)
-- Name: reviews_id_seq; Type: SEQUENCE; Schema: public; Owner: postgres
--

CREATE SEQUENCE public.reviews_id_seq
    AS integer
    START WITH 1
    INCREMENT BY 1
    NO MINVALUE
    NO MAXVALUE
    CACHE 1;


ALTER SEQUENCE public.reviews_id_seq OWNER TO postgres;

--
-- TOC entry 5569 (class 0 OID 0)
-- Dependencies: 254
-- Name: reviews_id_seq; Type: SEQUENCE OWNED BY; Schema: public; Owner: postgres
--

ALTER SEQUENCE public.reviews_id_seq OWNED BY public.reviews.id;


--
-- TOC entry 269 (class 1259 OID 18131)
-- Name: tag_history; Type: TABLE; Schema: public; Owner: postgres
--

CREATE TABLE public.tag_history (
    id integer NOT NULL,
    entity_type text NOT NULL,
    entity_id integer NOT NULL,
    tag_id integer NOT NULL,
    action text NOT NULL,
    performed_by integer,
    performed_at timestamp without time zone DEFAULT CURRENT_TIMESTAMP,
    reason text,
    CONSTRAINT tag_history_action_check CHECK ((action = ANY (ARRAY['added'::text, 'removed'::text]))),
    CONSTRAINT tag_history_entity_type_check CHECK ((entity_type = ANY (ARRAY['campaign'::text, 'platform'::text])))
);


ALTER TABLE public.tag_history OWNER TO postgres;

--
-- TOC entry 268 (class 1259 OID 18130)
-- Name: tag_history_id_seq; Type: SEQUENCE; Schema: public; Owner: postgres
--

CREATE SEQUENCE public.tag_history_id_seq
    AS integer
    START WITH 1
    INCREMENT BY 1
    NO MINVALUE
    NO MAXVALUE
    CACHE 1;


ALTER SEQUENCE public.tag_history_id_seq OWNER TO postgres;

--
-- TOC entry 5570 (class 0 OID 0)
-- Dependencies: 268
-- Name: tag_history_id_seq; Type: SEQUENCE OWNED BY; Schema: public; Owner: postgres
--

ALTER SEQUENCE public.tag_history_id_seq OWNED BY public.tag_history.id;


--
-- TOC entry 250 (class 1259 OID 17906)
-- Name: tag_relations; Type: TABLE; Schema: public; Owner: postgres
--

CREATE TABLE public.tag_relations (
    tag1_id integer NOT NULL,
    tag2_id integer NOT NULL,
    strength numeric(3,2) DEFAULT 0.50,
    relation_type text DEFAULT 'related'::text,
    created_at timestamp without time zone DEFAULT CURRENT_TIMESTAMP,
    updated_at timestamp without time zone DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT tag_relations_check CHECK ((tag1_id < tag2_id))
);


ALTER TABLE public.tag_relations OWNER TO postgres;

--
-- TOC entry 271 (class 1259 OID 18148)
-- Name: tag_suggestions; Type: TABLE; Schema: public; Owner: postgres
--

CREATE TABLE public.tag_suggestions (
    id integer NOT NULL,
    entity_type text NOT NULL,
    entity_id integer NOT NULL,
    suggested_tags jsonb NOT NULL,
    confidence_scores jsonb NOT NULL,
    status text DEFAULT 'pending'::text,
    created_at timestamp without time zone DEFAULT CURRENT_TIMESTAMP,
    reviewed_at timestamp without time zone,
    reviewed_by integer
);


ALTER TABLE public.tag_suggestions OWNER TO postgres;

--
-- TOC entry 270 (class 1259 OID 18147)
-- Name: tag_suggestions_id_seq; Type: SEQUENCE; Schema: public; Owner: postgres
--

CREATE SEQUENCE public.tag_suggestions_id_seq
    AS integer
    START WITH 1
    INCREMENT BY 1
    NO MINVALUE
    NO MAXVALUE
    CACHE 1;


ALTER SEQUENCE public.tag_suggestions_id_seq OWNER TO postgres;

--
-- TOC entry 5571 (class 0 OID 0)
-- Dependencies: 270
-- Name: tag_suggestions_id_seq; Type: SEQUENCE OWNED BY; Schema: public; Owner: postgres
--

ALTER SEQUENCE public.tag_suggestions_id_seq OWNED BY public.tag_suggestions.id;


--
-- TOC entry 249 (class 1259 OID 17891)
-- Name: tags; Type: TABLE; Schema: public; Owner: postgres
--

CREATE TABLE public.tags (
    id integer NOT NULL,
    name text NOT NULL,
    category text,
    description text,
    usage_count integer DEFAULT 0,
    created_at timestamp without time zone DEFAULT CURRENT_TIMESTAMP,
    slug text,
    is_active boolean DEFAULT true,
    parent_id integer,
    metadata jsonb DEFAULT '{}'::jsonb,
    ai_confidence numeric(3,2),
    popularity_score numeric(5,2) DEFAULT 0,
    last_used_at timestamp without time zone,
    CONSTRAINT tags_category_check CHECK ((category = ANY (ARRAY['interest'::text, 'demographic'::text, 'behavior'::text, 'industry'::text, 'other'::text])))
);


ALTER TABLE public.tags OWNER TO postgres;

--
-- TOC entry 248 (class 1259 OID 17890)
-- Name: tags_id_seq; Type: SEQUENCE; Schema: public; Owner: postgres
--

CREATE SEQUENCE public.tags_id_seq
    AS integer
    START WITH 1
    INCREMENT BY 1
    NO MINVALUE
    NO MAXVALUE
    CACHE 1;


ALTER SEQUENCE public.tags_id_seq OWNER TO postgres;

--
-- TOC entry 5572 (class 0 OID 0)
-- Dependencies: 248
-- Name: tags_id_seq; Type: SEQUENCE OWNED BY; Schema: public; Owner: postgres
--

ALTER SEQUENCE public.tags_id_seq OWNED BY public.tags.id;


--
-- TOC entry 247 (class 1259 OID 17874)
-- Name: transaction_details; Type: TABLE; Schema: public; Owner: postgres
--

CREATE TABLE public.transaction_details (
    transaction_id integer NOT NULL,
    platform_fee_amount numeric(10,2) DEFAULT 0,
    platform_fee_rate numeric(5,2),
    payment_processor_fee numeric(10,2) DEFAULT 0,
    tax_amount numeric(10,2) DEFAULT 0,
    payment_method text,
    payment_processor text,
    external_transaction_id text,
    metadata text DEFAULT '{}'::text,
    ip_address text,
    device_fingerprint text,
    risk_score numeric(3,2),
    fraud_check_result text
);


ALTER TABLE public.transaction_details OWNER TO postgres;

--
-- TOC entry 246 (class 1259 OID 17827)
-- Name: transactions; Type: TABLE; Schema: public; Owner: postgres
--

CREATE TABLE public.transactions (
    id integer NOT NULL,
    type text NOT NULL,
    status text NOT NULL,
    from_user_id integer,
    to_user_id integer,
    campaign_id integer,
    platform_id integer,
    booking_id integer,
    amount numeric(10,2) NOT NULL,
    currency text DEFAULT 'USD'::text NOT NULL,
    description text,
    created_at timestamp without time zone DEFAULT CURRENT_TIMESTAMP,
    processed_at timestamp without time zone,
    CONSTRAINT transactions_status_check CHECK ((status = ANY (ARRAY['pending'::text, 'processing'::text, 'completed'::text, 'failed'::text, 'cancelled'::text, 'reversed'::text]))),
    CONSTRAINT transactions_type_check CHECK ((type = ANY (ARRAY['deposit'::text, 'withdrawal'::text, 'campaign_payment'::text, 'platform_earning'::text, 'refund'::text, 'fee'::text, 'subscription'::text, 'loyalty_purchase'::text])))
);


ALTER TABLE public.transactions OWNER TO postgres;

--
-- TOC entry 5573 (class 0 OID 0)
-- Dependencies: 246
-- Name: TABLE transactions; Type: COMMENT; Schema: public; Owner: postgres
--

COMMENT ON TABLE public.transactions IS 'Финансовые транзакции в системе';


--
-- TOC entry 5574 (class 0 OID 0)
-- Dependencies: 246
-- Name: COLUMN transactions.status; Type: COMMENT; Schema: public; Owner: postgres
--

COMMENT ON COLUMN public.transactions.status IS 'Статус транзакции в системе обработки платежей';


--
-- TOC entry 245 (class 1259 OID 17826)
-- Name: transactions_id_seq; Type: SEQUENCE; Schema: public; Owner: postgres
--

CREATE SEQUENCE public.transactions_id_seq
    AS integer
    START WITH 1
    INCREMENT BY 1
    NO MINVALUE
    NO MAXVALUE
    CACHE 1;


ALTER SEQUENCE public.transactions_id_seq OWNER TO postgres;

--
-- TOC entry 5575 (class 0 OID 0)
-- Dependencies: 245
-- Name: transactions_id_seq; Type: SEQUENCE OWNED BY; Schema: public; Owner: postgres
--

ALTER SEQUENCE public.transactions_id_seq OWNED BY public.transactions.id;


--
-- TOC entry 226 (class 1259 OID 16528)
-- Name: user_api_access; Type: TABLE; Schema: public; Owner: postgres
--

CREATE TABLE public.user_api_access (
    id integer NOT NULL,
    user_id integer NOT NULL,
    api_key text NOT NULL,
    api_secret_hash text NOT NULL,
    name text,
    permissions text DEFAULT '[]'::text,
    rate_limit integer DEFAULT 1000,
    is_active boolean DEFAULT true,
    last_used_at timestamp without time zone,
    expires_at timestamp without time zone,
    created_at timestamp without time zone DEFAULT CURRENT_TIMESTAMP
);


ALTER TABLE public.user_api_access OWNER TO postgres;

--
-- TOC entry 225 (class 1259 OID 16527)
-- Name: user_api_access_id_seq; Type: SEQUENCE; Schema: public; Owner: postgres
--

CREATE SEQUENCE public.user_api_access_id_seq
    AS integer
    START WITH 1
    INCREMENT BY 1
    NO MINVALUE
    NO MAXVALUE
    CACHE 1;


ALTER SEQUENCE public.user_api_access_id_seq OWNER TO postgres;

--
-- TOC entry 5576 (class 0 OID 0)
-- Dependencies: 225
-- Name: user_api_access_id_seq; Type: SEQUENCE OWNED BY; Schema: public; Owner: postgres
--

ALTER SEQUENCE public.user_api_access_id_seq OWNED BY public.user_api_access.id;


--
-- TOC entry 222 (class 1259 OID 16473)
-- Name: user_loyalty; Type: TABLE; Schema: public; Owner: postgres
--

CREATE TABLE public.user_loyalty (
    user_id integer NOT NULL,
    loyalty_points integer DEFAULT 0,
    loyalty_level integer DEFAULT 1,
    total_points_earned integer DEFAULT 0,
    total_points_spent integer DEFAULT 0,
    referral_code text,
    referred_by integer,
    referral_count integer DEFAULT 0,
    referral_earnings numeric(10,2) DEFAULT 0.00,
    achievements_unlocked text DEFAULT '[]'::text,
    badges_earned text DEFAULT '[]'::text,
    joined_loyalty_at timestamp without time zone DEFAULT CURRENT_TIMESTAMP,
    updated_at timestamp without time zone DEFAULT CURRENT_TIMESTAMP
);


ALTER TABLE public.user_loyalty OWNER TO postgres;

--
-- TOC entry 220 (class 1259 OID 16429)
-- Name: user_profiles; Type: TABLE; Schema: public; Owner: postgres
--

CREATE TABLE public.user_profiles (
    user_id integer NOT NULL,
    phone text,
    phone_verified boolean DEFAULT false,
    avatar_url text,
    bio text,
    company_name text,
    company_verified boolean DEFAULT false,
    preferred_language text DEFAULT 'en'::text,
    timezone text DEFAULT 'UTC'::text,
    notification_settings text DEFAULT '{}'::text,
    updated_at timestamp without time zone DEFAULT CURRENT_TIMESTAMP
);


ALTER TABLE public.user_profiles OWNER TO postgres;

--
-- TOC entry 266 (class 1259 OID 18079)
-- Name: user_full_info; Type: VIEW; Schema: public; Owner: postgres
--

CREATE VIEW public.user_full_info AS
 SELECT u.id,
    u.username,
    u.email,
    u.email_verified,
    u.password_hash,
    u.two_factor_enabled,
    u.two_factor_secret,
    u.is_admin,
    u.is_moderator,
    u.status,
    u.banned_until,
    u.ban_reason,
    u.last_login_at,
    u.login_count,
    u.created_at,
    u.updated_at,
    up.phone,
    up.phone_verified,
    up.avatar_url,
    up.bio,
    up.company_name,
    up.company_verified,
    up.preferred_language,
    up.timezone,
    up.notification_settings,
    uf.balance,
    uf.balance_on_hold,
    uf.total_earned,
    uf.total_spent,
    uf.subscription_plan,
    uf.subscription_expires_at,
    ul.loyalty_points,
    ul.loyalty_level,
    ul.referral_code,
    ul.referral_count,
    ul.achievements_unlocked,
    ul.badges_earned
   FROM (((public.users u
     LEFT JOIN public.user_profiles up ON ((u.id = up.user_id)))
     LEFT JOIN public.user_finances uf ON ((u.id = uf.user_id)))
     LEFT JOIN public.user_loyalty ul ON ((u.id = ul.user_id)));


ALTER VIEW public.user_full_info OWNER TO postgres;

--
-- TOC entry 224 (class 1259 OID 16507)
-- Name: user_verification_tokens; Type: TABLE; Schema: public; Owner: postgres
--

CREATE TABLE public.user_verification_tokens (
    id integer NOT NULL,
    user_id integer NOT NULL,
    token text NOT NULL,
    type text NOT NULL,
    expires_at timestamp without time zone NOT NULL,
    used_at timestamp without time zone,
    created_at timestamp without time zone DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT user_verification_tokens_type_check CHECK ((type = ANY (ARRAY['email'::text, 'phone'::text, 'password_reset'::text, 'api_activation'::text])))
);


ALTER TABLE public.user_verification_tokens OWNER TO postgres;

--
-- TOC entry 223 (class 1259 OID 16506)
-- Name: user_verification_tokens_id_seq; Type: SEQUENCE; Schema: public; Owner: postgres
--

CREATE SEQUENCE public.user_verification_tokens_id_seq
    AS integer
    START WITH 1
    INCREMENT BY 1
    NO MINVALUE
    NO MAXVALUE
    CACHE 1;


ALTER SEQUENCE public.user_verification_tokens_id_seq OWNER TO postgres;

--
-- TOC entry 5577 (class 0 OID 0)
-- Dependencies: 223
-- Name: user_verification_tokens_id_seq; Type: SEQUENCE OWNED BY; Schema: public; Owner: postgres
--

ALTER SEQUENCE public.user_verification_tokens_id_seq OWNED BY public.user_verification_tokens.id;


--
-- TOC entry 218 (class 1259 OID 16399)
-- Name: users_id_seq; Type: SEQUENCE; Schema: public; Owner: postgres
--

CREATE SEQUENCE public.users_id_seq
    AS integer
    START WITH 1
    INCREMENT BY 1
    NO MINVALUE
    NO MAXVALUE
    CACHE 1;


ALTER SEQUENCE public.users_id_seq OWNER TO postgres;

--
-- TOC entry 5578 (class 0 OID 0)
-- Dependencies: 218
-- Name: users_id_seq; Type: SEQUENCE OWNED BY; Schema: public; Owner: postgres
--

ALTER SEQUENCE public.users_id_seq OWNED BY public.users.id;


--
-- TOC entry 5092 (class 2604 OID 18010)
-- Name: audit_log id; Type: DEFAULT; Schema: public; Owner: postgres
--

ALTER TABLE ONLY public.audit_log ALTER COLUMN id SET DEFAULT nextval('public.audit_log_id_seq'::regclass);


--
-- TOC entry 5016 (class 2604 OID 17702)
-- Name: campaign_platforms id; Type: DEFAULT; Schema: public; Owner: postgres
--

ALTER TABLE ONLY public.campaign_platforms ALTER COLUMN id SET DEFAULT nextval('public.campaign_platforms_id_seq'::regclass);


--
-- TOC entry 4970 (class 2604 OID 17568)
-- Name: campaigns id; Type: DEFAULT; Schema: public; Owner: postgres
--

ALTER TABLE ONLY public.campaigns ALTER COLUMN id SET DEFAULT nextval('public.campaigns_id_seq'::regclass);


--
-- TOC entry 5094 (class 2604 OID 18029)
-- Name: migrations id; Type: DEFAULT; Schema: public; Owner: postgres
--

ALTER TABLE ONLY public.migrations ALTER COLUMN id SET DEFAULT nextval('public.migrations_id_seq'::regclass);


--
-- TOC entry 5081 (class 2604 OID 17959)
-- Name: notifications id; Type: DEFAULT; Schema: public; Owner: postgres
--

ALTER TABLE ONLY public.notifications ALTER COLUMN id SET DEFAULT nextval('public.notifications_id_seq'::regclass);


--
-- TOC entry 4893 (class 2604 OID 17347)
-- Name: platforms id; Type: DEFAULT; Schema: public; Owner: postgres
--

ALTER TABLE ONLY public.platforms ALTER COLUMN id SET DEFAULT nextval('public.platforms_id_seq'::regclass);


--
-- TOC entry 5087 (class 2604 OID 17983)
-- Name: reviews id; Type: DEFAULT; Schema: public; Owner: postgres
--

ALTER TABLE ONLY public.reviews ALTER COLUMN id SET DEFAULT nextval('public.reviews_id_seq'::regclass);


--
-- TOC entry 5098 (class 2604 OID 18134)
-- Name: tag_history id; Type: DEFAULT; Schema: public; Owner: postgres
--

ALTER TABLE ONLY public.tag_history ALTER COLUMN id SET DEFAULT nextval('public.tag_history_id_seq'::regclass);


--
-- TOC entry 5100 (class 2604 OID 18151)
-- Name: tag_suggestions id; Type: DEFAULT; Schema: public; Owner: postgres
--

ALTER TABLE ONLY public.tag_suggestions ALTER COLUMN id SET DEFAULT nextval('public.tag_suggestions_id_seq'::regclass);


--
-- TOC entry 5069 (class 2604 OID 17894)
-- Name: tags id; Type: DEFAULT; Schema: public; Owner: postgres
--

ALTER TABLE ONLY public.tags ALTER COLUMN id SET DEFAULT nextval('public.tags_id_seq'::regclass);


--
-- TOC entry 5062 (class 2604 OID 17830)
-- Name: transactions id; Type: DEFAULT; Schema: public; Owner: postgres
--

ALTER TABLE ONLY public.transactions ALTER COLUMN id SET DEFAULT nextval('public.transactions_id_seq'::regclass);


--
-- TOC entry 4888 (class 2604 OID 16531)
-- Name: user_api_access id; Type: DEFAULT; Schema: public; Owner: postgres
--

ALTER TABLE ONLY public.user_api_access ALTER COLUMN id SET DEFAULT nextval('public.user_api_access_id_seq'::regclass);


--
-- TOC entry 4886 (class 2604 OID 16510)
-- Name: user_verification_tokens id; Type: DEFAULT; Schema: public; Owner: postgres
--

ALTER TABLE ONLY public.user_verification_tokens ALTER COLUMN id SET DEFAULT nextval('public.user_verification_tokens_id_seq'::regclass);


--
-- TOC entry 4853 (class 2604 OID 16403)
-- Name: users id; Type: DEFAULT; Schema: public; Owner: postgres
--

ALTER TABLE ONLY public.users ALTER COLUMN id SET DEFAULT nextval('public.users_id_seq'::regclass);


--
-- TOC entry 5296 (class 2606 OID 18015)
-- Name: audit_log audit_log_pkey; Type: CONSTRAINT; Schema: public; Owner: postgres
--

ALTER TABLE ONLY public.audit_log
    ADD CONSTRAINT audit_log_pkey PRIMARY KEY (id);


--
-- TOC entry 5232 (class 2606 OID 17637)
-- Name: campaign_creatives campaign_creatives_pkey; Type: CONSTRAINT; Schema: public; Owner: postgres
--

ALTER TABLE ONLY public.campaign_creatives
    ADD CONSTRAINT campaign_creatives_pkey PRIMARY KEY (campaign_id);


--
-- TOC entry 5234 (class 2606 OID 17661)
-- Name: campaign_optimization campaign_optimization_pkey; Type: CONSTRAINT; Schema: public; Owner: postgres
--

ALTER TABLE ONLY public.campaign_optimization
    ADD CONSTRAINT campaign_optimization_pkey PRIMARY KEY (campaign_id);


--
-- TOC entry 5238 (class 2606 OID 17689)
-- Name: campaign_performance campaign_performance_pkey; Type: CONSTRAINT; Schema: public; Owner: postgres
--

ALTER TABLE ONLY public.campaign_performance
    ADD CONSTRAINT campaign_performance_pkey PRIMARY KEY (campaign_id);


--
-- TOC entry 5243 (class 2606 OID 17725)
-- Name: campaign_platforms campaign_platforms_campaign_id_platform_id_start_date_end_d_key; Type: CONSTRAINT; Schema: public; Owner: postgres
--

ALTER TABLE ONLY public.campaign_platforms
    ADD CONSTRAINT campaign_platforms_campaign_id_platform_id_start_date_end_d_key UNIQUE (campaign_id, platform_id, start_date, end_date);


--
-- TOC entry 5245 (class 2606 OID 17723)
-- Name: campaign_platforms campaign_platforms_pkey; Type: CONSTRAINT; Schema: public; Owner: postgres
--

ALTER TABLE ONLY public.campaign_platforms
    ADD CONSTRAINT campaign_platforms_pkey PRIMARY KEY (id);


--
-- TOC entry 5253 (class 2606 OID 17780)
-- Name: campaign_scheduling campaign_scheduling_pkey; Type: CONSTRAINT; Schema: public; Owner: postgres
--

ALTER TABLE ONLY public.campaign_scheduling
    ADD CONSTRAINT campaign_scheduling_pkey PRIMARY KEY (campaign_id);


--
-- TOC entry 5305 (class 2606 OID 18105)
-- Name: campaign_tags campaign_tags_pkey; Type: CONSTRAINT; Schema: public; Owner: postgres
--

ALTER TABLE ONLY public.campaign_tags
    ADD CONSTRAINT campaign_tags_pkey PRIMARY KEY (campaign_id, tag_id);


--
-- TOC entry 5257 (class 2606 OID 17815)
-- Name: campaign_targeting campaign_targeting_pkey; Type: CONSTRAINT; Schema: public; Owner: postgres
--

ALTER TABLE ONLY public.campaign_targeting
    ADD CONSTRAINT campaign_targeting_pkey PRIMARY KEY (campaign_id);


--
-- TOC entry 5221 (class 2606 OID 17591)
-- Name: campaigns campaigns_pkey; Type: CONSTRAINT; Schema: public; Owner: postgres
--

ALTER TABLE ONLY public.campaigns
    ADD CONSTRAINT campaigns_pkey PRIMARY KEY (id);


--
-- TOC entry 5301 (class 2606 OID 18036)
-- Name: migrations migrations_filename_key; Type: CONSTRAINT; Schema: public; Owner: postgres
--

ALTER TABLE ONLY public.migrations
    ADD CONSTRAINT migrations_filename_key UNIQUE (filename);


--
-- TOC entry 5303 (class 2606 OID 18034)
-- Name: migrations migrations_pkey; Type: CONSTRAINT; Schema: public; Owner: postgres
--

ALTER TABLE ONLY public.migrations
    ADD CONSTRAINT migrations_pkey PRIMARY KEY (id);


--
-- TOC entry 5290 (class 2606 OID 17971)
-- Name: notifications notifications_pkey; Type: CONSTRAINT; Schema: public; Owner: postgres
--

ALTER TABLE ONLY public.notifications
    ADD CONSTRAINT notifications_pkey PRIMARY KEY (id);


--
-- TOC entry 5216 (class 2606 OID 17536)
-- Name: platform_ad_formats platform_ad_formats_pkey; Type: CONSTRAINT; Schema: public; Owner: postgres
--

ALTER TABLE ONLY public.platform_ad_formats
    ADD CONSTRAINT platform_ad_formats_pkey PRIMARY KEY (platform_id);


--
-- TOC entry 5197 (class 2606 OID 17392)
-- Name: platform_audience platform_audience_pkey; Type: CONSTRAINT; Schema: public; Owner: postgres
--

ALTER TABLE ONLY public.platform_audience
    ADD CONSTRAINT platform_audience_pkey PRIMARY KEY (platform_id);


--
-- TOC entry 5218 (class 2606 OID 17558)
-- Name: platform_availability platform_availability_pkey; Type: CONSTRAINT; Schema: public; Owner: postgres
--

ALTER TABLE ONLY public.platform_availability
    ADD CONSTRAINT platform_availability_pkey PRIMARY KEY (platform_id);


--
-- TOC entry 5214 (class 2606 OID 17503)
-- Name: platform_moderation platform_moderation_pkey; Type: CONSTRAINT; Schema: public; Owner: postgres
--

ALTER TABLE ONLY public.platform_moderation
    ADD CONSTRAINT platform_moderation_pkey PRIMARY KEY (platform_id);


--
-- TOC entry 5210 (class 2606 OID 17477)
-- Name: platform_performance platform_performance_pkey; Type: CONSTRAINT; Schema: public; Owner: postgres
--

ALTER TABLE ONLY public.platform_performance
    ADD CONSTRAINT platform_performance_pkey PRIMARY KEY (platform_id);


--
-- TOC entry 5201 (class 2606 OID 17417)
-- Name: platform_pricing platform_pricing_pkey; Type: CONSTRAINT; Schema: public; Owner: postgres
--

ALTER TABLE ONLY public.platform_pricing
    ADD CONSTRAINT platform_pricing_pkey PRIMARY KEY (platform_id);


--
-- TOC entry 5285 (class 2606 OID 17940)
-- Name: platform_tags platform_tags_pkey; Type: CONSTRAINT; Schema: public; Owner: postgres
--

ALTER TABLE ONLY public.platform_tags
    ADD CONSTRAINT platform_tags_pkey PRIMARY KEY (platform_id, tag_id);


--
-- TOC entry 5205 (class 2606 OID 17444)
-- Name: platform_verification platform_verification_pkey; Type: CONSTRAINT; Schema: public; Owner: postgres
--

ALTER TABLE ONLY public.platform_verification
    ADD CONSTRAINT platform_verification_pkey PRIMARY KEY (platform_id);


--
-- TOC entry 5193 (class 2606 OID 17359)
-- Name: platforms platforms_pkey; Type: CONSTRAINT; Schema: public; Owner: postgres
--

ALTER TABLE ONLY public.platforms
    ADD CONSTRAINT platforms_pkey PRIMARY KEY (id);


--
-- TOC entry 5294 (class 2606 OID 17994)
-- Name: reviews reviews_pkey; Type: CONSTRAINT; Schema: public; Owner: postgres
--

ALTER TABLE ONLY public.reviews
    ADD CONSTRAINT reviews_pkey PRIMARY KEY (id);


--
-- TOC entry 5309 (class 2606 OID 18141)
-- Name: tag_history tag_history_pkey; Type: CONSTRAINT; Schema: public; Owner: postgres
--

ALTER TABLE ONLY public.tag_history
    ADD CONSTRAINT tag_history_pkey PRIMARY KEY (id);


--
-- TOC entry 5281 (class 2606 OID 17917)
-- Name: tag_relations tag_relations_pkey; Type: CONSTRAINT; Schema: public; Owner: postgres
--

ALTER TABLE ONLY public.tag_relations
    ADD CONSTRAINT tag_relations_pkey PRIMARY KEY (tag1_id, tag2_id);


--
-- TOC entry 5311 (class 2606 OID 18157)
-- Name: tag_suggestions tag_suggestions_pkey; Type: CONSTRAINT; Schema: public; Owner: postgres
--

ALTER TABLE ONLY public.tag_suggestions
    ADD CONSTRAINT tag_suggestions_pkey PRIMARY KEY (id);


--
-- TOC entry 5272 (class 2606 OID 17903)
-- Name: tags tags_name_key; Type: CONSTRAINT; Schema: public; Owner: postgres
--

ALTER TABLE ONLY public.tags
    ADD CONSTRAINT tags_name_key UNIQUE (name);


--
-- TOC entry 5274 (class 2606 OID 17901)
-- Name: tags tags_pkey; Type: CONSTRAINT; Schema: public; Owner: postgres
--

ALTER TABLE ONLY public.tags
    ADD CONSTRAINT tags_pkey PRIMARY KEY (id);


--
-- TOC entry 5276 (class 2606 OID 18119)
-- Name: tags tags_slug_key; Type: CONSTRAINT; Schema: public; Owner: postgres
--

ALTER TABLE ONLY public.tags
    ADD CONSTRAINT tags_slug_key UNIQUE (slug);


--
-- TOC entry 5268 (class 2606 OID 17884)
-- Name: transaction_details transaction_details_pkey; Type: CONSTRAINT; Schema: public; Owner: postgres
--

ALTER TABLE ONLY public.transaction_details
    ADD CONSTRAINT transaction_details_pkey PRIMARY KEY (transaction_id);


--
-- TOC entry 5266 (class 2606 OID 17838)
-- Name: transactions transactions_pkey; Type: CONSTRAINT; Schema: public; Owner: postgres
--

ALTER TABLE ONLY public.transactions
    ADD CONSTRAINT transactions_pkey PRIMARY KEY (id);


--
-- TOC entry 5184 (class 2606 OID 16541)
-- Name: user_api_access user_api_access_api_key_key; Type: CONSTRAINT; Schema: public; Owner: postgres
--

ALTER TABLE ONLY public.user_api_access
    ADD CONSTRAINT user_api_access_api_key_key UNIQUE (api_key);


--
-- TOC entry 5186 (class 2606 OID 16539)
-- Name: user_api_access user_api_access_pkey; Type: CONSTRAINT; Schema: public; Owner: postgres
--

ALTER TABLE ONLY public.user_api_access
    ADD CONSTRAINT user_api_access_pkey PRIMARY KEY (id);


--
-- TOC entry 5165 (class 2606 OID 16465)
-- Name: user_finances user_finances_pkey; Type: CONSTRAINT; Schema: public; Owner: postgres
--

ALTER TABLE ONLY public.user_finances
    ADD CONSTRAINT user_finances_pkey PRIMARY KEY (user_id);


--
-- TOC entry 5170 (class 2606 OID 16489)
-- Name: user_loyalty user_loyalty_pkey; Type: CONSTRAINT; Schema: public; Owner: postgres
--

ALTER TABLE ONLY public.user_loyalty
    ADD CONSTRAINT user_loyalty_pkey PRIMARY KEY (user_id);


--
-- TOC entry 5172 (class 2606 OID 16491)
-- Name: user_loyalty user_loyalty_referral_code_key; Type: CONSTRAINT; Schema: public; Owner: postgres
--

ALTER TABLE ONLY public.user_loyalty
    ADD CONSTRAINT user_loyalty_referral_code_key UNIQUE (referral_code);


--
-- TOC entry 5163 (class 2606 OID 16441)
-- Name: user_profiles user_profiles_pkey; Type: CONSTRAINT; Schema: public; Owner: postgres
--

ALTER TABLE ONLY public.user_profiles
    ADD CONSTRAINT user_profiles_pkey PRIMARY KEY (user_id);


--
-- TOC entry 5177 (class 2606 OID 16516)
-- Name: user_verification_tokens user_verification_tokens_pkey; Type: CONSTRAINT; Schema: public; Owner: postgres
--

ALTER TABLE ONLY public.user_verification_tokens
    ADD CONSTRAINT user_verification_tokens_pkey PRIMARY KEY (id);


--
-- TOC entry 5179 (class 2606 OID 16518)
-- Name: user_verification_tokens user_verification_tokens_token_key; Type: CONSTRAINT; Schema: public; Owner: postgres
--

ALTER TABLE ONLY public.user_verification_tokens
    ADD CONSTRAINT user_verification_tokens_token_key UNIQUE (token);


--
-- TOC entry 5155 (class 2606 OID 16420)
-- Name: users users_email_key; Type: CONSTRAINT; Schema: public; Owner: postgres
--

ALTER TABLE ONLY public.users
    ADD CONSTRAINT users_email_key UNIQUE (email);


--
-- TOC entry 5157 (class 2606 OID 16416)
-- Name: users users_pkey; Type: CONSTRAINT; Schema: public; Owner: postgres
--

ALTER TABLE ONLY public.users
    ADD CONSTRAINT users_pkey PRIMARY KEY (id);


--
-- TOC entry 5159 (class 2606 OID 16418)
-- Name: users users_username_key; Type: CONSTRAINT; Schema: public; Owner: postgres
--

ALTER TABLE ONLY public.users
    ADD CONSTRAINT users_username_key UNIQUE (username);


--
-- TOC entry 5219 (class 1259 OID 17610)
-- Name: campaigns_fts_idx; Type: INDEX; Schema: public; Owner: postgres
--

CREATE INDEX campaigns_fts_idx ON public.campaigns USING gin (fts_vector);


--
-- TOC entry 5297 (class 1259 OID 18023)
-- Name: idx_audit_log_action; Type: INDEX; Schema: public; Owner: postgres
--

CREATE INDEX idx_audit_log_action ON public.audit_log USING btree (action);


--
-- TOC entry 5298 (class 1259 OID 18022)
-- Name: idx_audit_log_entity; Type: INDEX; Schema: public; Owner: postgres
--

CREATE INDEX idx_audit_log_entity ON public.audit_log USING btree (entity_type, entity_id);


--
-- TOC entry 5299 (class 1259 OID 18021)
-- Name: idx_audit_log_user; Type: INDEX; Schema: public; Owner: postgres
--

CREATE INDEX idx_audit_log_user ON public.audit_log USING btree (user_id);


--
-- TOC entry 5235 (class 1259 OID 17668)
-- Name: idx_campaign_optimization_enabled; Type: INDEX; Schema: public; Owner: postgres
--

CREATE INDEX idx_campaign_optimization_enabled ON public.campaign_optimization USING btree (auto_optimization_enabled);


--
-- TOC entry 5236 (class 1259 OID 17667)
-- Name: idx_campaign_optimization_goal; Type: INDEX; Schema: public; Owner: postgres
--

CREATE INDEX idx_campaign_optimization_goal ON public.campaign_optimization USING btree (optimization_goal);


--
-- TOC entry 5239 (class 1259 OID 17696)
-- Name: idx_campaign_performance_conversions; Type: INDEX; Schema: public; Owner: postgres
--

CREATE INDEX idx_campaign_performance_conversions ON public.campaign_performance USING btree (conversions_total);


--
-- TOC entry 5240 (class 1259 OID 17697)
-- Name: idx_campaign_performance_impressions; Type: INDEX; Schema: public; Owner: postgres
--

CREATE INDEX idx_campaign_performance_impressions ON public.campaign_performance USING btree (impressions_total);


--
-- TOC entry 5241 (class 1259 OID 17695)
-- Name: idx_campaign_performance_platforms; Type: INDEX; Schema: public; Owner: postgres
--

CREATE INDEX idx_campaign_performance_platforms ON public.campaign_performance USING btree (active_platforms_count);


--
-- TOC entry 5246 (class 1259 OID 18090)
-- Name: idx_campaign_platforms_active_dates; Type: INDEX; Schema: public; Owner: postgres
--

CREATE INDEX idx_campaign_platforms_active_dates ON public.campaign_platforms USING btree (start_date, end_date) WHERE (status = 'active'::text);


--
-- TOC entry 5247 (class 1259 OID 17750)
-- Name: idx_campaign_platforms_campaign; Type: INDEX; Schema: public; Owner: postgres
--

CREATE INDEX idx_campaign_platforms_campaign ON public.campaign_platforms USING btree (campaign_id);


--
-- TOC entry 5248 (class 1259 OID 17747)
-- Name: idx_campaign_platforms_dates; Type: INDEX; Schema: public; Owner: postgres
--

CREATE INDEX idx_campaign_platforms_dates ON public.campaign_platforms USING btree (start_date, end_date);


--
-- TOC entry 5249 (class 1259 OID 17746)
-- Name: idx_campaign_platforms_payment; Type: INDEX; Schema: public; Owner: postgres
--

CREATE INDEX idx_campaign_platforms_payment ON public.campaign_platforms USING btree (payment_status);


--
-- TOC entry 5250 (class 1259 OID 17749)
-- Name: idx_campaign_platforms_platform; Type: INDEX; Schema: public; Owner: postgres
--

CREATE INDEX idx_campaign_platforms_platform ON public.campaign_platforms USING btree (platform_id);


--
-- TOC entry 5251 (class 1259 OID 17748)
-- Name: idx_campaign_platforms_status; Type: INDEX; Schema: public; Owner: postgres
--

CREATE INDEX idx_campaign_platforms_status ON public.campaign_platforms USING btree (status);


--
-- TOC entry 5254 (class 1259 OID 17786)
-- Name: idx_campaign_scheduling_report; Type: INDEX; Schema: public; Owner: postgres
--

CREATE INDEX idx_campaign_scheduling_report ON public.campaign_scheduling USING btree (report_schedule);


--
-- TOC entry 5255 (class 1259 OID 17787)
-- Name: idx_campaign_scheduling_type; Type: INDEX; Schema: public; Owner: postgres
--

CREATE INDEX idx_campaign_scheduling_type ON public.campaign_scheduling USING btree (schedule_type);


--
-- TOC entry 5306 (class 1259 OID 18117)
-- Name: idx_campaign_tags_relevance; Type: INDEX; Schema: public; Owner: postgres
--

CREATE INDEX idx_campaign_tags_relevance ON public.campaign_tags USING btree (relevance_score DESC);


--
-- TOC entry 5307 (class 1259 OID 18116)
-- Name: idx_campaign_tags_tag; Type: INDEX; Schema: public; Owner: postgres
--

CREATE INDEX idx_campaign_tags_tag ON public.campaign_tags USING btree (tag_id);


--
-- TOC entry 5258 (class 1259 OID 17821)
-- Name: idx_campaign_targeting_gender; Type: INDEX; Schema: public; Owner: postgres
--

CREATE INDEX idx_campaign_targeting_gender ON public.campaign_targeting USING btree (target_gender);


--
-- TOC entry 5259 (class 1259 OID 17822)
-- Name: idx_campaign_targeting_primary_tag; Type: INDEX; Schema: public; Owner: postgres
--

CREATE INDEX idx_campaign_targeting_primary_tag ON public.campaign_targeting USING btree (primary_tag);


--
-- TOC entry 5222 (class 1259 OID 17607)
-- Name: idx_campaigns_approval_status; Type: INDEX; Schema: public; Owner: postgres
--

CREATE INDEX idx_campaigns_approval_status ON public.campaigns USING btree (approval_status);


--
-- TOC entry 5223 (class 1259 OID 17602)
-- Name: idx_campaigns_budget_spent; Type: INDEX; Schema: public; Owner: postgres
--

CREATE INDEX idx_campaigns_budget_spent ON public.campaigns USING btree (budget_spent);


--
-- TOC entry 5224 (class 1259 OID 17606)
-- Name: idx_campaigns_dates; Type: INDEX; Schema: public; Owner: postgres
--

CREATE INDEX idx_campaigns_dates ON public.campaigns USING btree (start_date, end_date);


--
-- TOC entry 5225 (class 1259 OID 17605)
-- Name: idx_campaigns_deleted; Type: INDEX; Schema: public; Owner: postgres
--

CREATE INDEX idx_campaigns_deleted ON public.campaigns USING btree (deleted_at);


--
-- TOC entry 5226 (class 1259 OID 18089)
-- Name: idx_campaigns_deleted_at; Type: INDEX; Schema: public; Owner: postgres
--

CREATE INDEX idx_campaigns_deleted_at ON public.campaigns USING btree (deleted_at) WHERE (deleted_at IS NULL);


--
-- TOC entry 5227 (class 1259 OID 17604)
-- Name: idx_campaigns_featured; Type: INDEX; Schema: public; Owner: postgres
--

CREATE INDEX idx_campaigns_featured ON public.campaigns USING btree (is_featured, featured_until);


--
-- TOC entry 5228 (class 1259 OID 17603)
-- Name: idx_campaigns_quality; Type: INDEX; Schema: public; Owner: postgres
--

CREATE INDEX idx_campaigns_quality ON public.campaigns USING btree (quality_score);


--
-- TOC entry 5229 (class 1259 OID 17608)
-- Name: idx_campaigns_status; Type: INDEX; Schema: public; Owner: postgres
--

CREATE INDEX idx_campaigns_status ON public.campaigns USING btree (status);


--
-- TOC entry 5230 (class 1259 OID 17609)
-- Name: idx_campaigns_user_id; Type: INDEX; Schema: public; Owner: postgres
--

CREATE INDEX idx_campaigns_user_id ON public.campaigns USING btree (user_id);


--
-- TOC entry 5286 (class 1259 OID 17978)
-- Name: idx_notifications_priority; Type: INDEX; Schema: public; Owner: postgres
--

CREATE INDEX idx_notifications_priority ON public.notifications USING btree (priority, created_at);


--
-- TOC entry 5287 (class 1259 OID 18091)
-- Name: idx_notifications_unread; Type: INDEX; Schema: public; Owner: postgres
--

CREATE INDEX idx_notifications_unread ON public.notifications USING btree (user_id) WHERE (status <> ALL (ARRAY['read'::text, 'failed'::text]));


--
-- TOC entry 5288 (class 1259 OID 17977)
-- Name: idx_notifications_user_unread; Type: INDEX; Schema: public; Owner: postgres
--

CREATE INDEX idx_notifications_user_unread ON public.notifications USING btree (user_id, status) WHERE (status <> 'read'::text);


--
-- TOC entry 5194 (class 1259 OID 17398)
-- Name: idx_platform_audience_size; Type: INDEX; Schema: public; Owner: postgres
--

CREATE INDEX idx_platform_audience_size ON public.platform_audience USING btree (audience_size);


--
-- TOC entry 5195 (class 1259 OID 17399)
-- Name: idx_platform_audience_verified; Type: INDEX; Schema: public; Owner: postgres
--

CREATE INDEX idx_platform_audience_verified ON public.platform_audience USING btree (audience_verified);


--
-- TOC entry 5211 (class 1259 OID 17515)
-- Name: idx_platform_moderation_priority; Type: INDEX; Schema: public; Owner: postgres
--

CREATE INDEX idx_platform_moderation_priority ON public.platform_moderation USING btree (moderation_priority);


--
-- TOC entry 5212 (class 1259 OID 17514)
-- Name: idx_platform_moderation_status; Type: INDEX; Schema: public; Owner: postgres
--

CREATE INDEX idx_platform_moderation_status ON public.platform_moderation USING btree (moderation_status);


--
-- TOC entry 5206 (class 1259 OID 17485)
-- Name: idx_platform_performance_campaigns; Type: INDEX; Schema: public; Owner: postgres
--

CREATE INDEX idx_platform_performance_campaigns ON public.platform_performance USING btree (active_campaigns_count);


--
-- TOC entry 5207 (class 1259 OID 17483)
-- Name: idx_platform_performance_quality; Type: INDEX; Schema: public; Owner: postgres
--

CREATE INDEX idx_platform_performance_quality ON public.platform_performance USING btree (quality_score);


--
-- TOC entry 5208 (class 1259 OID 17484)
-- Name: idx_platform_performance_rating; Type: INDEX; Schema: public; Owner: postgres
--

CREATE INDEX idx_platform_performance_rating ON public.platform_performance USING btree (rating);


--
-- TOC entry 5198 (class 1259 OID 17423)
-- Name: idx_platform_pricing_model; Type: INDEX; Schema: public; Owner: postgres
--

CREATE INDEX idx_platform_pricing_model ON public.platform_pricing USING btree (pricing_model);


--
-- TOC entry 5199 (class 1259 OID 17424)
-- Name: idx_platform_pricing_range; Type: INDEX; Schema: public; Owner: postgres
--

CREATE INDEX idx_platform_pricing_range ON public.platform_pricing USING btree (price_range);


--
-- TOC entry 5282 (class 1259 OID 18128)
-- Name: idx_platform_tags_platform; Type: INDEX; Schema: public; Owner: postgres
--

CREATE INDEX idx_platform_tags_platform ON public.platform_tags USING btree (platform_id);


--
-- TOC entry 5283 (class 1259 OID 18129)
-- Name: idx_platform_tags_tag; Type: INDEX; Schema: public; Owner: postgres
--

CREATE INDEX idx_platform_tags_tag ON public.platform_tags USING btree (tag_id);


--
-- TOC entry 5202 (class 1259 OID 17456)
-- Name: idx_platform_verification_level; Type: INDEX; Schema: public; Owner: postgres
--

CREATE INDEX idx_platform_verification_level ON public.platform_verification USING btree (verification_level);


--
-- TOC entry 5203 (class 1259 OID 17455)
-- Name: idx_platform_verification_status; Type: INDEX; Schema: public; Owner: postgres
--

CREATE INDEX idx_platform_verification_status ON public.platform_verification USING btree (verification_status);


--
-- TOC entry 5187 (class 1259 OID 17367)
-- Name: idx_platforms_category; Type: INDEX; Schema: public; Owner: postgres
--

CREATE INDEX idx_platforms_category ON public.platforms USING btree (primary_category);


--
-- TOC entry 5188 (class 1259 OID 18088)
-- Name: idx_platforms_deleted_at; Type: INDEX; Schema: public; Owner: postgres
--

CREATE INDEX idx_platforms_deleted_at ON public.platforms USING btree (deleted_at) WHERE (deleted_at IS NULL);


--
-- TOC entry 5189 (class 1259 OID 17366)
-- Name: idx_platforms_type; Type: INDEX; Schema: public; Owner: postgres
--

CREATE INDEX idx_platforms_type ON public.platforms USING btree (type);


--
-- TOC entry 5190 (class 1259 OID 17365)
-- Name: idx_platforms_user_status; Type: INDEX; Schema: public; Owner: postgres
--

CREATE INDEX idx_platforms_user_status ON public.platforms USING btree (user_id, status);


--
-- TOC entry 5291 (class 1259 OID 18000)
-- Name: idx_reviews_entity; Type: INDEX; Schema: public; Owner: postgres
--

CREATE INDEX idx_reviews_entity ON public.reviews USING btree (entity_type, entity_id, status);


--
-- TOC entry 5292 (class 1259 OID 18001)
-- Name: idx_reviews_reviewer; Type: INDEX; Schema: public; Owner: postgres
--

CREATE INDEX idx_reviews_reviewer ON public.reviews USING btree (reviewer_id);


--
-- TOC entry 5277 (class 1259 OID 17928)
-- Name: idx_tag_relations_strength; Type: INDEX; Schema: public; Owner: postgres
--

CREATE INDEX idx_tag_relations_strength ON public.tag_relations USING btree (strength DESC);


--
-- TOC entry 5278 (class 1259 OID 17929)
-- Name: idx_tag_relations_tag1; Type: INDEX; Schema: public; Owner: postgres
--

CREATE INDEX idx_tag_relations_tag1 ON public.tag_relations USING btree (tag1_id);


--
-- TOC entry 5279 (class 1259 OID 17930)
-- Name: idx_tag_relations_tag2; Type: INDEX; Schema: public; Owner: postgres
--

CREATE INDEX idx_tag_relations_tag2 ON public.tag_relations USING btree (tag2_id);


--
-- TOC entry 5269 (class 1259 OID 17905)
-- Name: idx_tags_name; Type: INDEX; Schema: public; Owner: postgres
--

CREATE INDEX idx_tags_name ON public.tags USING btree (name);


--
-- TOC entry 5270 (class 1259 OID 17904)
-- Name: idx_tags_usage; Type: INDEX; Schema: public; Owner: postgres
--

CREATE INDEX idx_tags_usage ON public.tags USING btree (usage_count DESC);


--
-- TOC entry 5260 (class 1259 OID 17867)
-- Name: idx_transactions_created; Type: INDEX; Schema: public; Owner: postgres
--

CREATE INDEX idx_transactions_created ON public.transactions USING btree (created_at);


--
-- TOC entry 5261 (class 1259 OID 18092)
-- Name: idx_transactions_pending; Type: INDEX; Schema: public; Owner: postgres
--

CREATE INDEX idx_transactions_pending ON public.transactions USING btree (created_at) WHERE (status = 'pending'::text);


--
-- TOC entry 5262 (class 1259 OID 17865)
-- Name: idx_transactions_status; Type: INDEX; Schema: public; Owner: postgres
--

CREATE INDEX idx_transactions_status ON public.transactions USING btree (status);


--
-- TOC entry 5263 (class 1259 OID 17866)
-- Name: idx_transactions_type; Type: INDEX; Schema: public; Owner: postgres
--

CREATE INDEX idx_transactions_type ON public.transactions USING btree (type);


--
-- TOC entry 5264 (class 1259 OID 17864)
-- Name: idx_transactions_users; Type: INDEX; Schema: public; Owner: postgres
--

CREATE INDEX idx_transactions_users ON public.transactions USING btree (from_user_id, to_user_id);


--
-- TOC entry 5180 (class 1259 OID 16547)
-- Name: idx_user_api_access_active; Type: INDEX; Schema: public; Owner: postgres
--

CREATE INDEX idx_user_api_access_active ON public.user_api_access USING btree (is_active);


--
-- TOC entry 5181 (class 1259 OID 16548)
-- Name: idx_user_api_access_key; Type: INDEX; Schema: public; Owner: postgres
--

CREATE INDEX idx_user_api_access_key ON public.user_api_access USING btree (api_key);


--
-- TOC entry 5182 (class 1259 OID 16549)
-- Name: idx_user_api_access_user; Type: INDEX; Schema: public; Owner: postgres
--

CREATE INDEX idx_user_api_access_user ON public.user_api_access USING btree (user_id);


--
-- TOC entry 5166 (class 1259 OID 16504)
-- Name: idx_user_loyalty_level; Type: INDEX; Schema: public; Owner: postgres
--

CREATE INDEX idx_user_loyalty_level ON public.user_loyalty USING btree (loyalty_level);


--
-- TOC entry 5167 (class 1259 OID 16503)
-- Name: idx_user_loyalty_referral_code; Type: INDEX; Schema: public; Owner: postgres
--

CREATE INDEX idx_user_loyalty_referral_code ON public.user_loyalty USING btree (referral_code);


--
-- TOC entry 5168 (class 1259 OID 16502)
-- Name: idx_user_loyalty_referred_by; Type: INDEX; Schema: public; Owner: postgres
--

CREATE INDEX idx_user_loyalty_referred_by ON public.user_loyalty USING btree (referred_by);


--
-- TOC entry 5160 (class 1259 OID 16448)
-- Name: idx_user_profiles_company; Type: INDEX; Schema: public; Owner: postgres
--

CREATE INDEX idx_user_profiles_company ON public.user_profiles USING btree (company_name);


--
-- TOC entry 5161 (class 1259 OID 16447)
-- Name: idx_user_profiles_verified; Type: INDEX; Schema: public; Owner: postgres
--

CREATE INDEX idx_user_profiles_verified ON public.user_profiles USING btree (company_verified);


--
-- TOC entry 5173 (class 1259 OID 16525)
-- Name: idx_user_verification_tokens_token; Type: INDEX; Schema: public; Owner: postgres
--

CREATE INDEX idx_user_verification_tokens_token ON public.user_verification_tokens USING btree (token);


--
-- TOC entry 5174 (class 1259 OID 16524)
-- Name: idx_user_verification_tokens_type; Type: INDEX; Schema: public; Owner: postgres
--

CREATE INDEX idx_user_verification_tokens_type ON public.user_verification_tokens USING btree (type);


--
-- TOC entry 5175 (class 1259 OID 16526)
-- Name: idx_user_verification_tokens_user; Type: INDEX; Schema: public; Owner: postgres
--

CREATE INDEX idx_user_verification_tokens_user ON public.user_verification_tokens USING btree (user_id);


--
-- TOC entry 5150 (class 1259 OID 16424)
-- Name: idx_users_email_verified; Type: INDEX; Schema: public; Owner: postgres
--

CREATE INDEX idx_users_email_verified ON public.users USING btree (email_verified);


--
-- TOC entry 5151 (class 1259 OID 16421)
-- Name: idx_users_last_login; Type: INDEX; Schema: public; Owner: postgres
--

CREATE INDEX idx_users_last_login ON public.users USING btree (last_login_at);


--
-- TOC entry 5152 (class 1259 OID 16422)
-- Name: idx_users_roles; Type: INDEX; Schema: public; Owner: postgres
--

CREATE INDEX idx_users_roles ON public.users USING btree (is_admin, is_moderator);


--
-- TOC entry 5153 (class 1259 OID 16423)
-- Name: idx_users_status; Type: INDEX; Schema: public; Owner: postgres
--

CREATE INDEX idx_users_status ON public.users USING btree (status);


--
-- TOC entry 5191 (class 1259 OID 17368)
-- Name: platforms_fts_idx; Type: INDEX; Schema: public; Owner: postgres
--

CREATE INDEX platforms_fts_idx ON public.platforms USING gin (fts_vector);


--
-- TOC entry 5364 (class 2620 OID 18040)
-- Name: platforms audit_platform_status_changes; Type: TRIGGER; Schema: public; Owner: postgres
--

CREATE TRIGGER audit_platform_status_changes AFTER UPDATE OF status ON public.platforms FOR EACH ROW EXECUTE FUNCTION public.audit_platform_status_changes();


--
-- TOC entry 5361 (class 2620 OID 18024)
-- Name: user_finances audit_user_balance_changes; Type: TRIGGER; Schema: public; Owner: postgres
--

CREATE TRIGGER audit_user_balance_changes AFTER UPDATE OF balance ON public.user_finances FOR EACH ROW EXECUTE FUNCTION public.audit_user_balance_changes();


--
-- TOC entry 5372 (class 2620 OID 18046)
-- Name: campaigns award_loyalty_points_on_campaign_complete; Type: TRIGGER; Schema: public; Owner: postgres
--

CREATE TRIGGER award_loyalty_points_on_campaign_complete AFTER UPDATE OF status ON public.campaigns FOR EACH ROW EXECUTE FUNCTION public.award_loyalty_points_on_campaign_complete();


--
-- TOC entry 5371 (class 2620 OID 17487)
-- Name: platform_performance calculate_platform_quality_score; Type: TRIGGER; Schema: public; Owner: postgres
--

CREATE TRIGGER calculate_platform_quality_score BEFORE UPDATE ON public.platform_performance FOR EACH ROW EXECUTE FUNCTION public.calculate_platform_quality_score();


--
-- TOC entry 5373 (class 2620 OID 18085)
-- Name: campaigns campaign_create_related_records; Type: TRIGGER; Schema: public; Owner: postgres
--

CREATE TRIGGER campaign_create_related_records AFTER INSERT ON public.campaigns FOR EACH ROW EXECUTE FUNCTION public.campaign_create_related_records();


--
-- TOC entry 5388 (class 2620 OID 17825)
-- Name: campaign_targeting campaigns_fts_tags_update; Type: TRIGGER; Schema: public; Owner: postgres
--

CREATE TRIGGER campaigns_fts_tags_update AFTER INSERT OR UPDATE OF tags ON public.campaign_targeting FOR EACH ROW EXECUTE FUNCTION public.campaign_targeting_update_fts();


--
-- TOC entry 5374 (class 2620 OID 17613)
-- Name: campaigns campaigns_fts_update; Type: TRIGGER; Schema: public; Owner: postgres
--

CREATE TRIGGER campaigns_fts_update BEFORE INSERT OR UPDATE ON public.campaigns FOR EACH ROW EXECUTE FUNCTION public.campaigns_fts_trigger();


--
-- TOC entry 5365 (class 2620 OID 18042)
-- Name: platforms check_subscription_limits_on_platform_create; Type: TRIGGER; Schema: public; Owner: postgres
--

CREATE TRIGGER check_subscription_limits_on_platform_create BEFORE INSERT ON public.platforms FOR EACH ROW EXECUTE FUNCTION public.check_subscription_limits_on_platform_create();


--
-- TOC entry 5393 (class 2620 OID 17954)
-- Name: platform_tags decrement_tag_usage_on_platform_tag_delete; Type: TRIGGER; Schema: public; Owner: postgres
--

CREATE TRIGGER decrement_tag_usage_on_platform_tag_delete AFTER DELETE ON public.platform_tags FOR EACH ROW EXECUTE FUNCTION public.decrement_tag_usage_on_platform_tag_delete();


--
-- TOC entry 5390 (class 2620 OID 17871)
-- Name: transactions hold_funds_on_transaction_create; Type: TRIGGER; Schema: public; Owner: postgres
--

CREATE TRIGGER hold_funds_on_transaction_create AFTER INSERT ON public.transactions FOR EACH ROW EXECUTE FUNCTION public.hold_funds_on_transaction_create();


--
-- TOC entry 5394 (class 2620 OID 17952)
-- Name: platform_tags increment_tag_usage_on_platform_tag_insert; Type: TRIGGER; Schema: public; Owner: postgres
--

CREATE TRIGGER increment_tag_usage_on_platform_tag_insert AFTER INSERT ON public.platform_tags FOR EACH ROW EXECUTE FUNCTION public.increment_tag_usage_on_platform_tag_insert();


--
-- TOC entry 5375 (class 2620 OID 18044)
-- Name: campaigns notify_on_campaign_approved; Type: TRIGGER; Schema: public; Owner: postgres
--

CREATE TRIGGER notify_on_campaign_approved AFTER UPDATE OF approval_status ON public.campaigns FOR EACH ROW EXECUTE FUNCTION public.notify_on_campaign_approved();


--
-- TOC entry 5382 (class 2620 OID 18048)
-- Name: campaign_platforms notify_on_platform_booked; Type: TRIGGER; Schema: public; Owner: postgres
--

CREATE TRIGGER notify_on_platform_booked AFTER INSERT ON public.campaign_platforms FOR EACH ROW EXECUTE FUNCTION public.notify_on_platform_booked();


--
-- TOC entry 5366 (class 2620 OID 18038)
-- Name: platforms platform_create_related_records; Type: TRIGGER; Schema: public; Owner: postgres
--

CREATE TRIGGER platform_create_related_records AFTER INSERT ON public.platforms FOR EACH ROW EXECUTE FUNCTION public.platform_create_related_records();


--
-- TOC entry 5367 (class 2620 OID 17371)
-- Name: platforms platforms_fts_update; Type: TRIGGER; Schema: public; Owner: postgres
--

CREATE TRIGGER platforms_fts_update BEFORE INSERT OR UPDATE ON public.platforms FOR EACH ROW EXECUTE FUNCTION public.platforms_fts_trigger();


--
-- TOC entry 5391 (class 2620 OID 17873)
-- Name: transactions release_hold_on_transaction_failure; Type: TRIGGER; Schema: public; Owner: postgres
--

CREATE TRIGGER release_hold_on_transaction_failure AFTER UPDATE OF status ON public.transactions FOR EACH ROW EXECUTE FUNCTION public.release_hold_on_transaction_failure();


--
-- TOC entry 5376 (class 2620 OID 17617)
-- Name: campaigns set_campaign_completed_at; Type: TRIGGER; Schema: public; Owner: postgres
--

CREATE TRIGGER set_campaign_completed_at BEFORE UPDATE OF status ON public.campaigns FOR EACH ROW EXECUTE FUNCTION public.set_campaign_completed_at();


--
-- TOC entry 5377 (class 2620 OID 17615)
-- Name: campaigns set_campaign_launched_at; Type: TRIGGER; Schema: public; Owner: postgres
--

CREATE TRIGGER set_campaign_launched_at BEFORE UPDATE OF status ON public.campaigns FOR EACH ROW EXECUTE FUNCTION public.set_campaign_launched_at();


--
-- TOC entry 5368 (class 2620 OID 17373)
-- Name: platforms set_platform_published_at; Type: TRIGGER; Schema: public; Owner: postgres
--

CREATE TRIGGER set_platform_published_at BEFORE UPDATE OF status ON public.platforms FOR EACH ROW EXECUTE FUNCTION public.set_platform_published_at();


--
-- TOC entry 5380 (class 2620 OID 17643)
-- Name: campaign_creatives update_campaign_creatives_timestamp; Type: TRIGGER; Schema: public; Owner: postgres
--

CREATE TRIGGER update_campaign_creatives_timestamp BEFORE UPDATE ON public.campaign_creatives FOR EACH ROW EXECUTE FUNCTION public.update_timestamp();


--
-- TOC entry 5378 (class 2620 OID 17619)
-- Name: campaigns update_campaign_days_remaining; Type: TRIGGER; Schema: public; Owner: postgres
--

CREATE TRIGGER update_campaign_days_remaining BEFORE INSERT OR UPDATE OF start_date, end_date ON public.campaigns FOR EACH ROW EXECUTE FUNCTION public.update_campaign_days_remaining();


--
-- TOC entry 5381 (class 2620 OID 17669)
-- Name: campaign_optimization update_campaign_optimization_timestamp; Type: TRIGGER; Schema: public; Owner: postgres
--

CREATE TRIGGER update_campaign_optimization_timestamp BEFORE UPDATE ON public.campaign_optimization FOR EACH ROW EXECUTE FUNCTION public.update_timestamp();


--
-- TOC entry 5383 (class 2620 OID 17753)
-- Name: campaign_platforms update_campaign_platform_counts; Type: TRIGGER; Schema: public; Owner: postgres
--

CREATE TRIGGER update_campaign_platform_counts AFTER INSERT ON public.campaign_platforms FOR EACH ROW EXECUTE FUNCTION public.update_campaign_platform_counts();


--
-- TOC entry 5384 (class 2620 OID 17757)
-- Name: campaign_platforms update_campaign_platform_counts_on_delete; Type: TRIGGER; Schema: public; Owner: postgres
--

CREATE TRIGGER update_campaign_platform_counts_on_delete AFTER DELETE ON public.campaign_platforms FOR EACH ROW EXECUTE FUNCTION public.update_campaign_platform_counts_on_delete();


--
-- TOC entry 5385 (class 2620 OID 17755)
-- Name: campaign_platforms update_campaign_platform_counts_on_status_change; Type: TRIGGER; Schema: public; Owner: postgres
--

CREATE TRIGGER update_campaign_platform_counts_on_status_change AFTER UPDATE OF status ON public.campaign_platforms FOR EACH ROW EXECUTE FUNCTION public.update_campaign_platform_counts_on_status_change();


--
-- TOC entry 5386 (class 2620 OID 17751)
-- Name: campaign_platforms update_campaign_platforms_updated_at; Type: TRIGGER; Schema: public; Owner: postgres
--

CREATE TRIGGER update_campaign_platforms_updated_at BEFORE UPDATE ON public.campaign_platforms FOR EACH ROW EXECUTE FUNCTION public.update_timestamp();


--
-- TOC entry 5387 (class 2620 OID 17788)
-- Name: campaign_scheduling update_campaign_scheduling_timestamp; Type: TRIGGER; Schema: public; Owner: postgres
--

CREATE TRIGGER update_campaign_scheduling_timestamp BEFORE UPDATE ON public.campaign_scheduling FOR EACH ROW EXECUTE FUNCTION public.update_timestamp();


--
-- TOC entry 5389 (class 2620 OID 17823)
-- Name: campaign_targeting update_campaign_targeting_timestamp; Type: TRIGGER; Schema: public; Owner: postgres
--

CREATE TRIGGER update_campaign_targeting_timestamp BEFORE UPDATE ON public.campaign_targeting FOR EACH ROW EXECUTE FUNCTION public.update_timestamp();


--
-- TOC entry 5379 (class 2620 OID 17611)
-- Name: campaigns update_campaigns_timestamp; Type: TRIGGER; Schema: public; Owner: postgres
--

CREATE TRIGGER update_campaigns_timestamp BEFORE UPDATE ON public.campaigns FOR EACH ROW EXECUTE FUNCTION public.update_timestamp();


--
-- TOC entry 5370 (class 2620 OID 17426)
-- Name: platform_pricing update_platform_price_range; Type: TRIGGER; Schema: public; Owner: postgres
--

CREATE TRIGGER update_platform_price_range BEFORE UPDATE OF price_cpm, price_flat_daily ON public.platform_pricing FOR EACH ROW EXECUTE FUNCTION public.update_platform_price_range();


--
-- TOC entry 5395 (class 2620 OID 18003)
-- Name: reviews update_platform_rating_on_review; Type: TRIGGER; Schema: public; Owner: postgres
--

CREATE TRIGGER update_platform_rating_on_review AFTER INSERT ON public.reviews FOR EACH ROW EXECUTE FUNCTION public.update_platform_rating_on_review();


--
-- TOC entry 5396 (class 2620 OID 18005)
-- Name: reviews update_platform_rating_on_review_status_change; Type: TRIGGER; Schema: public; Owner: postgres
--

CREATE TRIGGER update_platform_rating_on_review_status_change AFTER UPDATE OF status ON public.reviews FOR EACH ROW EXECUTE FUNCTION public.update_platform_rating_on_review_status_change();


--
-- TOC entry 5369 (class 2620 OID 17369)
-- Name: platforms update_platforms_timestamp; Type: TRIGGER; Schema: public; Owner: postgres
--

CREATE TRIGGER update_platforms_timestamp BEFORE UPDATE ON public.platforms FOR EACH ROW EXECUTE FUNCTION public.update_timestamp();


--
-- TOC entry 5392 (class 2620 OID 17869)
-- Name: transactions update_user_balances_on_transaction_complete; Type: TRIGGER; Schema: public; Owner: postgres
--

CREATE TRIGGER update_user_balances_on_transaction_complete BEFORE UPDATE OF status ON public.transactions FOR EACH ROW EXECUTE FUNCTION public.update_user_balances_on_transaction_complete();


--
-- TOC entry 5362 (class 2620 OID 16471)
-- Name: user_finances update_user_finances_timestamp; Type: TRIGGER; Schema: public; Owner: postgres
--

CREATE TRIGGER update_user_finances_timestamp BEFORE UPDATE ON public.user_finances FOR EACH ROW EXECUTE FUNCTION public.update_timestamp();


--
-- TOC entry 5357 (class 2620 OID 16428)
-- Name: users update_user_login_stats; Type: TRIGGER; Schema: public; Owner: postgres
--

CREATE TRIGGER update_user_login_stats BEFORE UPDATE OF last_login_at ON public.users FOR EACH ROW EXECUTE FUNCTION public.update_user_login_stats();


--
-- TOC entry 5363 (class 2620 OID 16505)
-- Name: user_loyalty update_user_loyalty_timestamp; Type: TRIGGER; Schema: public; Owner: postgres
--

CREATE TRIGGER update_user_loyalty_timestamp BEFORE UPDATE ON public.user_loyalty FOR EACH ROW EXECUTE FUNCTION public.update_timestamp();


--
-- TOC entry 5360 (class 2620 OID 16449)
-- Name: user_profiles update_user_profiles_timestamp; Type: TRIGGER; Schema: public; Owner: postgres
--

CREATE TRIGGER update_user_profiles_timestamp BEFORE UPDATE ON public.user_profiles FOR EACH ROW EXECUTE FUNCTION public.update_timestamp();


--
-- TOC entry 5358 (class 2620 OID 16426)
-- Name: users update_users_timestamp; Type: TRIGGER; Schema: public; Owner: postgres
--

CREATE TRIGGER update_users_timestamp BEFORE UPDATE ON public.users FOR EACH ROW EXECUTE FUNCTION public.update_timestamp();


--
-- TOC entry 5359 (class 2620 OID 18087)
-- Name: users user_create_related_records; Type: TRIGGER; Schema: public; Owner: postgres
--

CREATE TRIGGER user_create_related_records AFTER INSERT ON public.users FOR EACH ROW EXECUTE FUNCTION public.user_create_related_records();


--
-- TOC entry 5352 (class 2606 OID 18016)
-- Name: audit_log audit_log_user_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: postgres
--

ALTER TABLE ONLY public.audit_log
    ADD CONSTRAINT audit_log_user_id_fkey FOREIGN KEY (user_id) REFERENCES public.users(id);


--
-- TOC entry 5330 (class 2606 OID 17638)
-- Name: campaign_creatives campaign_creatives_campaign_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: postgres
--

ALTER TABLE ONLY public.campaign_creatives
    ADD CONSTRAINT campaign_creatives_campaign_id_fkey FOREIGN KEY (campaign_id) REFERENCES public.campaigns(id) ON DELETE CASCADE;


--
-- TOC entry 5331 (class 2606 OID 17662)
-- Name: campaign_optimization campaign_optimization_campaign_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: postgres
--

ALTER TABLE ONLY public.campaign_optimization
    ADD CONSTRAINT campaign_optimization_campaign_id_fkey FOREIGN KEY (campaign_id) REFERENCES public.campaigns(id) ON DELETE CASCADE;


--
-- TOC entry 5332 (class 2606 OID 17690)
-- Name: campaign_performance campaign_performance_campaign_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: postgres
--

ALTER TABLE ONLY public.campaign_performance
    ADD CONSTRAINT campaign_performance_campaign_id_fkey FOREIGN KEY (campaign_id) REFERENCES public.campaigns(id) ON DELETE CASCADE;


--
-- TOC entry 5333 (class 2606 OID 17726)
-- Name: campaign_platforms campaign_platforms_campaign_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: postgres
--

ALTER TABLE ONLY public.campaign_platforms
    ADD CONSTRAINT campaign_platforms_campaign_id_fkey FOREIGN KEY (campaign_id) REFERENCES public.campaigns(id) ON DELETE CASCADE;


--
-- TOC entry 5334 (class 2606 OID 17736)
-- Name: campaign_platforms campaign_platforms_created_by_fkey; Type: FK CONSTRAINT; Schema: public; Owner: postgres
--

ALTER TABLE ONLY public.campaign_platforms
    ADD CONSTRAINT campaign_platforms_created_by_fkey FOREIGN KEY (created_by) REFERENCES public.users(id);


--
-- TOC entry 5335 (class 2606 OID 17741)
-- Name: campaign_platforms campaign_platforms_platform_approved_by_fkey; Type: FK CONSTRAINT; Schema: public; Owner: postgres
--

ALTER TABLE ONLY public.campaign_platforms
    ADD CONSTRAINT campaign_platforms_platform_approved_by_fkey FOREIGN KEY (platform_approved_by) REFERENCES public.users(id);


--
-- TOC entry 5336 (class 2606 OID 17731)
-- Name: campaign_platforms campaign_platforms_platform_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: postgres
--

ALTER TABLE ONLY public.campaign_platforms
    ADD CONSTRAINT campaign_platforms_platform_id_fkey FOREIGN KEY (platform_id) REFERENCES public.platforms(id) ON DELETE CASCADE;


--
-- TOC entry 5337 (class 2606 OID 17781)
-- Name: campaign_scheduling campaign_scheduling_campaign_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: postgres
--

ALTER TABLE ONLY public.campaign_scheduling
    ADD CONSTRAINT campaign_scheduling_campaign_id_fkey FOREIGN KEY (campaign_id) REFERENCES public.campaigns(id) ON DELETE CASCADE;


--
-- TOC entry 5353 (class 2606 OID 18106)
-- Name: campaign_tags campaign_tags_campaign_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: postgres
--

ALTER TABLE ONLY public.campaign_tags
    ADD CONSTRAINT campaign_tags_campaign_id_fkey FOREIGN KEY (campaign_id) REFERENCES public.campaigns(id) ON DELETE CASCADE;


--
-- TOC entry 5354 (class 2606 OID 18111)
-- Name: campaign_tags campaign_tags_tag_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: postgres
--

ALTER TABLE ONLY public.campaign_tags
    ADD CONSTRAINT campaign_tags_tag_id_fkey FOREIGN KEY (tag_id) REFERENCES public.tags(id) ON DELETE CASCADE;


--
-- TOC entry 5338 (class 2606 OID 17816)
-- Name: campaign_targeting campaign_targeting_campaign_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: postgres
--

ALTER TABLE ONLY public.campaign_targeting
    ADD CONSTRAINT campaign_targeting_campaign_id_fkey FOREIGN KEY (campaign_id) REFERENCES public.campaigns(id) ON DELETE CASCADE;


--
-- TOC entry 5328 (class 2606 OID 17597)
-- Name: campaigns campaigns_approved_by_fkey; Type: FK CONSTRAINT; Schema: public; Owner: postgres
--

ALTER TABLE ONLY public.campaigns
    ADD CONSTRAINT campaigns_approved_by_fkey FOREIGN KEY (approved_by) REFERENCES public.users(id) ON DELETE SET NULL;


--
-- TOC entry 5329 (class 2606 OID 17592)
-- Name: campaigns campaigns_user_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: postgres
--

ALTER TABLE ONLY public.campaigns
    ADD CONSTRAINT campaigns_user_id_fkey FOREIGN KEY (user_id) REFERENCES public.users(id) ON DELETE CASCADE;


--
-- TOC entry 5350 (class 2606 OID 17972)
-- Name: notifications notifications_user_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: postgres
--

ALTER TABLE ONLY public.notifications
    ADD CONSTRAINT notifications_user_id_fkey FOREIGN KEY (user_id) REFERENCES public.users(id) ON DELETE CASCADE;


--
-- TOC entry 5326 (class 2606 OID 17537)
-- Name: platform_ad_formats platform_ad_formats_platform_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: postgres
--

ALTER TABLE ONLY public.platform_ad_formats
    ADD CONSTRAINT platform_ad_formats_platform_id_fkey FOREIGN KEY (platform_id) REFERENCES public.platforms(id) ON DELETE CASCADE;


--
-- TOC entry 5319 (class 2606 OID 17393)
-- Name: platform_audience platform_audience_platform_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: postgres
--

ALTER TABLE ONLY public.platform_audience
    ADD CONSTRAINT platform_audience_platform_id_fkey FOREIGN KEY (platform_id) REFERENCES public.platforms(id) ON DELETE CASCADE;


--
-- TOC entry 5327 (class 2606 OID 17559)
-- Name: platform_availability platform_availability_platform_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: postgres
--

ALTER TABLE ONLY public.platform_availability
    ADD CONSTRAINT platform_availability_platform_id_fkey FOREIGN KEY (platform_id) REFERENCES public.platforms(id) ON DELETE CASCADE;


--
-- TOC entry 5324 (class 2606 OID 17509)
-- Name: platform_moderation platform_moderation_moderated_by_fkey; Type: FK CONSTRAINT; Schema: public; Owner: postgres
--

ALTER TABLE ONLY public.platform_moderation
    ADD CONSTRAINT platform_moderation_moderated_by_fkey FOREIGN KEY (moderated_by) REFERENCES public.users(id);


--
-- TOC entry 5325 (class 2606 OID 17504)
-- Name: platform_moderation platform_moderation_platform_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: postgres
--

ALTER TABLE ONLY public.platform_moderation
    ADD CONSTRAINT platform_moderation_platform_id_fkey FOREIGN KEY (platform_id) REFERENCES public.platforms(id) ON DELETE CASCADE;


--
-- TOC entry 5323 (class 2606 OID 17478)
-- Name: platform_performance platform_performance_platform_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: postgres
--

ALTER TABLE ONLY public.platform_performance
    ADD CONSTRAINT platform_performance_platform_id_fkey FOREIGN KEY (platform_id) REFERENCES public.platforms(id) ON DELETE CASCADE;


--
-- TOC entry 5320 (class 2606 OID 17418)
-- Name: platform_pricing platform_pricing_platform_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: postgres
--

ALTER TABLE ONLY public.platform_pricing
    ADD CONSTRAINT platform_pricing_platform_id_fkey FOREIGN KEY (platform_id) REFERENCES public.platforms(id) ON DELETE CASCADE;


--
-- TOC entry 5348 (class 2606 OID 17941)
-- Name: platform_tags platform_tags_platform_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: postgres
--

ALTER TABLE ONLY public.platform_tags
    ADD CONSTRAINT platform_tags_platform_id_fkey FOREIGN KEY (platform_id) REFERENCES public.platforms(id) ON DELETE CASCADE;


--
-- TOC entry 5349 (class 2606 OID 17946)
-- Name: platform_tags platform_tags_tag_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: postgres
--

ALTER TABLE ONLY public.platform_tags
    ADD CONSTRAINT platform_tags_tag_id_fkey FOREIGN KEY (tag_id) REFERENCES public.tags(id) ON DELETE CASCADE;


--
-- TOC entry 5321 (class 2606 OID 17445)
-- Name: platform_verification platform_verification_platform_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: postgres
--

ALTER TABLE ONLY public.platform_verification
    ADD CONSTRAINT platform_verification_platform_id_fkey FOREIGN KEY (platform_id) REFERENCES public.platforms(id) ON DELETE CASCADE;


--
-- TOC entry 5322 (class 2606 OID 17450)
-- Name: platform_verification platform_verification_verified_by_fkey; Type: FK CONSTRAINT; Schema: public; Owner: postgres
--

ALTER TABLE ONLY public.platform_verification
    ADD CONSTRAINT platform_verification_verified_by_fkey FOREIGN KEY (verified_by) REFERENCES public.users(id);


--
-- TOC entry 5318 (class 2606 OID 17360)
-- Name: platforms platforms_user_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: postgres
--

ALTER TABLE ONLY public.platforms
    ADD CONSTRAINT platforms_user_id_fkey FOREIGN KEY (user_id) REFERENCES public.users(id) ON DELETE CASCADE;


--
-- TOC entry 5351 (class 2606 OID 17995)
-- Name: reviews reviews_reviewer_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: postgres
--

ALTER TABLE ONLY public.reviews
    ADD CONSTRAINT reviews_reviewer_id_fkey FOREIGN KEY (reviewer_id) REFERENCES public.users(id);


--
-- TOC entry 5355 (class 2606 OID 18142)
-- Name: tag_history tag_history_performed_by_fkey; Type: FK CONSTRAINT; Schema: public; Owner: postgres
--

ALTER TABLE ONLY public.tag_history
    ADD CONSTRAINT tag_history_performed_by_fkey FOREIGN KEY (performed_by) REFERENCES public.users(id);


--
-- TOC entry 5346 (class 2606 OID 17918)
-- Name: tag_relations tag_relations_tag1_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: postgres
--

ALTER TABLE ONLY public.tag_relations
    ADD CONSTRAINT tag_relations_tag1_id_fkey FOREIGN KEY (tag1_id) REFERENCES public.tags(id) ON DELETE CASCADE;


--
-- TOC entry 5347 (class 2606 OID 17923)
-- Name: tag_relations tag_relations_tag2_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: postgres
--

ALTER TABLE ONLY public.tag_relations
    ADD CONSTRAINT tag_relations_tag2_id_fkey FOREIGN KEY (tag2_id) REFERENCES public.tags(id) ON DELETE CASCADE;


--
-- TOC entry 5356 (class 2606 OID 18158)
-- Name: tag_suggestions tag_suggestions_reviewed_by_fkey; Type: FK CONSTRAINT; Schema: public; Owner: postgres
--

ALTER TABLE ONLY public.tag_suggestions
    ADD CONSTRAINT tag_suggestions_reviewed_by_fkey FOREIGN KEY (reviewed_by) REFERENCES public.users(id);


--
-- TOC entry 5345 (class 2606 OID 18121)
-- Name: tags tags_parent_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: postgres
--

ALTER TABLE ONLY public.tags
    ADD CONSTRAINT tags_parent_id_fkey FOREIGN KEY (parent_id) REFERENCES public.tags(id);


--
-- TOC entry 5344 (class 2606 OID 17885)
-- Name: transaction_details transaction_details_transaction_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: postgres
--

ALTER TABLE ONLY public.transaction_details
    ADD CONSTRAINT transaction_details_transaction_id_fkey FOREIGN KEY (transaction_id) REFERENCES public.transactions(id) ON DELETE CASCADE;


--
-- TOC entry 5339 (class 2606 OID 17859)
-- Name: transactions transactions_booking_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: postgres
--

ALTER TABLE ONLY public.transactions
    ADD CONSTRAINT transactions_booking_id_fkey FOREIGN KEY (booking_id) REFERENCES public.campaign_platforms(id) ON DELETE CASCADE;


--
-- TOC entry 5340 (class 2606 OID 17849)
-- Name: transactions transactions_campaign_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: postgres
--

ALTER TABLE ONLY public.transactions
    ADD CONSTRAINT transactions_campaign_id_fkey FOREIGN KEY (campaign_id) REFERENCES public.campaigns(id) ON DELETE CASCADE;


--
-- TOC entry 5341 (class 2606 OID 17839)
-- Name: transactions transactions_from_user_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: postgres
--

ALTER TABLE ONLY public.transactions
    ADD CONSTRAINT transactions_from_user_id_fkey FOREIGN KEY (from_user_id) REFERENCES public.users(id) ON DELETE CASCADE;


--
-- TOC entry 5342 (class 2606 OID 17854)
-- Name: transactions transactions_platform_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: postgres
--

ALTER TABLE ONLY public.transactions
    ADD CONSTRAINT transactions_platform_id_fkey FOREIGN KEY (platform_id) REFERENCES public.platforms(id) ON DELETE CASCADE;


--
-- TOC entry 5343 (class 2606 OID 17844)
-- Name: transactions transactions_to_user_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: postgres
--

ALTER TABLE ONLY public.transactions
    ADD CONSTRAINT transactions_to_user_id_fkey FOREIGN KEY (to_user_id) REFERENCES public.users(id) ON DELETE CASCADE;


--
-- TOC entry 5317 (class 2606 OID 16542)
-- Name: user_api_access user_api_access_user_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: postgres
--

ALTER TABLE ONLY public.user_api_access
    ADD CONSTRAINT user_api_access_user_id_fkey FOREIGN KEY (user_id) REFERENCES public.users(id) ON DELETE CASCADE;


--
-- TOC entry 5313 (class 2606 OID 16466)
-- Name: user_finances user_finances_user_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: postgres
--

ALTER TABLE ONLY public.user_finances
    ADD CONSTRAINT user_finances_user_id_fkey FOREIGN KEY (user_id) REFERENCES public.users(id) ON DELETE CASCADE;


--
-- TOC entry 5314 (class 2606 OID 16497)
-- Name: user_loyalty user_loyalty_referred_by_fkey; Type: FK CONSTRAINT; Schema: public; Owner: postgres
--

ALTER TABLE ONLY public.user_loyalty
    ADD CONSTRAINT user_loyalty_referred_by_fkey FOREIGN KEY (referred_by) REFERENCES public.users(id);


--
-- TOC entry 5315 (class 2606 OID 16492)
-- Name: user_loyalty user_loyalty_user_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: postgres
--

ALTER TABLE ONLY public.user_loyalty
    ADD CONSTRAINT user_loyalty_user_id_fkey FOREIGN KEY (user_id) REFERENCES public.users(id) ON DELETE CASCADE;


--
-- TOC entry 5312 (class 2606 OID 16442)
-- Name: user_profiles user_profiles_user_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: postgres
--

ALTER TABLE ONLY public.user_profiles
    ADD CONSTRAINT user_profiles_user_id_fkey FOREIGN KEY (user_id) REFERENCES public.users(id) ON DELETE CASCADE;


--
-- TOC entry 5316 (class 2606 OID 16519)
-- Name: user_verification_tokens user_verification_tokens_user_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: postgres
--

ALTER TABLE ONLY public.user_verification_tokens
    ADD CONSTRAINT user_verification_tokens_user_id_fkey FOREIGN KEY (user_id) REFERENCES public.users(id) ON DELETE CASCADE;


-- Completed on 2025-08-29 13:32:19

--
-- PostgreSQL database dump complete
--

\unrestrict GQKCIScQ0lrUMWHuCI8YmySaZ6x65f0JHsFAi4cyV9hGFGueKP6O4i3se3NSZ4j

