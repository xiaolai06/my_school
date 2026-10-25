import { useCallback, useMemo, useState, type FormEvent } from 'react';
import { Link, useLocation, useNavigate } from 'react-router-dom';

import { loginSchema, toFieldErrors } from '@orulink/shared';

import { AuthLayout } from '@/components/AuthLayout.js';
import { FormField, PasswordField } from '@/components/FormField.js';
import {
  IconBook,
  IconCheck,
  IconGrowth,
  IconUser,
  IconCampus,
  IconLock,
  IconUsers,
} from '@/components/Icons.js';
import { FormAlert, SubmitButton } from '@/components/SubmitButton.js';
import { authApi } from '@/features/auth/api.js';
import { useAuth } from '@/features/auth/auth-context.js';
import { useAsyncSubmit } from '@/lib/useAsyncSubmit.js';
import styles from '@/styles/auth-form.module.css';
import { postLoginPath } from '@/app/AuthRoutes';

/**
 * 登录页。
 *
 * 与设计稿 12-登录页.png 对应：
 * 左侧品牌叙事区，右侧白色表单卡片。
 */
export function LoginPage() {
  const navigate = useNavigate();
  const location = useLocation();
  const destination = postLoginPath(location.state);
  const { acceptSession } = useAuth();

  const [identifier, setIdentifier] = useState('');
  const [password, setPassword] = useState('');
  const [rememberMe, setRememberMe] = useState(true);
  const [ssoNotice, setSsoNotice] = useState(false);
  /** 客户端校验的错误：仅在首次提交后才显示，避免一上来就满屏红字 */
  const [touched, setTouched] = useState(false);

  const action = useCallback(
    async (input: { identifier: string; password: string; rememberMe: boolean }, signal: AbortSignal) => {
      const session = await authApi.login(input, signal);
      signal.throwIfAborted();
      acceptSession(session);
      navigate(destination, { replace: true });
    },
    [acceptSession, navigate, destination],
  );

  const { submitting, formError, fieldErrors, submit, setFieldErrors } = useAsyncSubmit(action);

  // 本地先行校验：给出即时反馈，不必等网络往返
  const clientErrors = useMemo(() => {
    if (!touched) return {};
    const parsed = loginSchema.safeParse({ identifier, password, rememberMe });
    return parsed.success ? {} : toFieldErrors(parsed.error);
  }, [touched, identifier, password, rememberMe]);

  const errorOf = (field: string): string | undefined =>
    clientErrors[field] ?? fieldErrors[field];

  const handleSubmit = (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    setTouched(true);

    const parsed = loginSchema.safeParse({ identifier, password, rememberMe });
    if (!parsed.success) {
      setFieldErrors(toFieldErrors(parsed.error));
      return;
    }
    void submit(parsed.data);
  };

  return (
    <AuthLayout
      background="authCampus"
      robot="robotAuth"
      topSlogan="让校园生活更智能 · 更高效 · 更美好"
      title={
        <>
          智能伙伴，
          <br />
          <span>陪伴更好的你</span>
        </>
      }
      subtitle="用 AI 连接校园，让学习、生活与成长更简单。"
      appearance="campus"
      showEncouragement={false}
      speech="今天的小目标，我们一起搞定！"
      speechTitle="嗨，同学，欢迎回来！"
      valuePoints={[
        { icon: <IconBook size={22} />, title: '智慧学习', description: '课程 · 资料 · 答疑' },
        { icon: <IconUsers size={22} />, title: '便捷生活', description: '服务 · 通知 · 日程' },
        { icon: <IconGrowth size={22} />, title: '成长陪伴', description: '规划 · 建议 · 更多可能' },
      ]}
      headerAction={
        <span className={styles.headerAction}>
          还没有账号？<Link to="/register">立即注册</Link>
        </span>
      }
    >
      <div className={styles.heading}>
        <h2 className={styles.cardTitle}>欢迎登录</h2>
        <p className={styles.cardSubtitle}>
          <strong>拾光校园</strong> · 校园伙伴
        </p>
      </div>

      {formError ? <FormAlert tone="error">{formError}</FormAlert> : null}

      <form className={styles.form} onSubmit={handleSubmit} noValidate>
        <FormField
          label="学号 / 邮箱"
          name="identifier"
          autoComplete="username"
          inputMode="email"
          placeholder="请输入学号或邮箱"
          icon={<IconUser size={18} />}
          value={identifier}
          error={errorOf('identifier')}
          onChange={(e) => setIdentifier(e.target.value)}
        />

        <PasswordField
          name="password"
          autoComplete="current-password"
          placeholder="请输入密码"
          icon={<IconLock size={18} />}
          value={password}
          error={errorOf('password')}
          onChange={(e) => setPassword(e.target.value)}
        />

        <div className={styles.row}>
          <label className={styles.checkbox}>
            <input
              type="checkbox"
              checked={rememberMe}
              onChange={(e) => setRememberMe(e.target.checked)}
            />
            <span className={styles.checkboxBox} aria-hidden="true">
              <IconCheck size={12} />
            </span>
            记住我
          </label>
          <Link className={styles.link} to="/reset-password">
            忘记密码？
          </Link>
        </div>

        <SubmitButton loading={submitting} loadingText="正在登录…">
          登录
        </SubmitButton>
      </form>

      <div className={styles.altDivider}>
        <span>其他登录方式</span>
      </div>

      <div className={styles.altMethods}>
        <button type="button" className={styles.altButton} onClick={() => setSsoNotice(true)}>
          <IconCampus size={21} />
          校园统一认证登录
        </button>
        {ssoNotice ? <p className={styles.methodNotice} role="status">校园统一认证暂未开放，请使用学号或邮箱登录。</p> : null}
      </div>

      <p className={styles.footerLink}>
        还没有账号？<Link to="/register">注册账号</Link>
      </p>
    </AuthLayout>
  );
}
