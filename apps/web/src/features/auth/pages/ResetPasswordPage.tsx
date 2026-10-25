import { useCallback, useEffect, useRef, useState, type FormEvent } from 'react';
import { Link, useNavigate } from 'react-router-dom';

import { resetPasswordSchema, toFieldErrors } from '@orulink/shared';

import { AuthLayout } from '@/components/AuthLayout.js';
import { FormField, PasswordField } from '@/components/FormField.js';
import { IconArrowLeft, IconKey, IconLock } from '@/components/Icons.js';
import { FormAlert, SubmitButton } from '@/components/SubmitButton.js';
import { authApi } from '@/features/auth/api.js';
import { useAuth } from '@/features/auth/auth-context.js';
import { useAsyncSubmit } from '@/lib/useAsyncSubmit.js';
import { useFormState, useFormValidation } from '@/lib/useForm.js';
import styles from '@/styles/auth-form.module.css';

/**
 * 找回密码页（重置密码）。
 *
 * 与设计稿 14-重置密码页.png 对应。
 * 流程：输入学号/邮箱 → 获取 6 位验证码 → 设置新密码。
 */
export function ResetPasswordPage() {
  const navigate = useNavigate();
  const { acceptSession } = useAuth();

  const { values, setValue, touched, markTouched } = useFormState({
    identifier: '',
    code: '',
    password: '',
    confirmPassword: '',
  });
  const [notice, setNotice] = useState<string | null>(null);

  /** 发送验证码的倒计时，避免用户反复点击触发限流。 */
  const [cooldown, setCooldown] = useState(0);
  const [sending, setSending] = useState(false);
  const timerRef = useRef<number | null>(null);
  const codeRequest = useRef<AbortController | null>(null);

  const startCooldown = useCallback((seconds: number) => {
    setCooldown(seconds);
    if (timerRef.current) window.clearInterval(timerRef.current);
    timerRef.current = window.setInterval(() => {
      setCooldown((prev) => {
        if (prev <= 1) {
          if (timerRef.current) window.clearInterval(timerRef.current);
          return 0;
        }
        return prev - 1;
      });
    }, 1000);
  }, []);

  // 卸载时必须停掉倒计时。
  // interval 只在 startCooldown 内部被清理，而 startCooldown 不会在离开页面时再跑一次，
  // 于是倒计时期间离开页面，它会一直每秒 setCooldown 直到归零。
  useEffect(() => {
    return () => {
      if (timerRef.current) window.clearInterval(timerRef.current);
      codeRequest.current?.abort();
    };
  }, []);

  const clientErrors = useFormValidation({
    schema: resetPasswordSchema,
    // schema 只覆盖这三个字段，confirmPassword 由跨字段规则单独校验
    value: { identifier: values.identifier, code: values.code, password: values.password },
    touched,
    confirmPassword: { password: values.password, confirmPassword: values.confirmPassword },
  });

  const action = useCallback(
    async (input: Parameters<typeof authApi.resetPassword>[0], signal: AbortSignal) => {
      const session = await authApi.resetPassword(input, signal);
      signal.throwIfAborted();
      // 重置成功即视为已登录，直接进入应用
      acceptSession(session);
      navigate('/app', { replace: true });
    },
    [acceptSession, navigate],
  );

  const { submitting, formError, fieldErrors, submit, setFieldErrors } = useAsyncSubmit(action);

  const errorOf = (field: string): string | undefined => clientErrors[field] ?? fieldErrors[field];

  const handleSendCode = async () => {
    if (codeRequest.current || sending || cooldown > 0) return;
    const identifier = values.identifier.trim();
    if (identifier.length < 4) {
      markTouched();
      setNotice(null);
      setFieldErrors({ identifier: '请先填写学号或邮箱' });
      return;
    }

    const controller = new AbortController();
    codeRequest.current = controller;
    setSending(true);
    setNotice(null);
    try {
      const result = await authApi.sendResetCode({ identifier }, controller.signal);
      controller.signal.throwIfAborted();
      startCooldown(result.cooldownSeconds);
      setNotice(
        result.devCode
          ? `【开发模式】验证码：${result.devCode}`
          : '验证码已发送，请查收邮箱或短信。',
      );
    } catch (error) {
      if (controller.signal.aborted) return;
      setNotice(error instanceof Error ? error.message : '验证码发送失败');
    } finally {
      if (codeRequest.current === controller) codeRequest.current = null;
      if (!controller.signal.aborted) setSending(false);
    }
  };

  const handleSubmit = (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    markTouched();
    setNotice(null);

    if (values.password !== values.confirmPassword) {
      setFieldErrors({ confirmPassword: '两次输入的密码不一致' });
      return;
    }

    const parsed = resetPasswordSchema.safeParse({
      identifier: values.identifier,
      code: values.code,
      password: values.password,
    });
    if (!parsed.success) {
      setFieldErrors(toFieldErrors(parsed.error));
      return;
    }
    void submit(parsed.data);
  };

  return (
    <AuthLayout
      pageTitle="重置密码"
      variant="reset"
      appearance="campus"
      showEncouragement={false}
      background="authCampus"
      robot="robotAuth"
      topSlogan="在更大的世界里，成为更好的自己"
      title={
        <>
          智能伙伴，
          <br />
          <span>让校园生活更简单</span>
        </>
      }
      subtitle="学习 · 生活 · 成长　拾光校园 一直在你身边"
      speech="找回密码，再接着探索校园。"
      speechTitle="别急，让我搭把手！"
      handwritten={'每一次重新出发，\n都有伙伴在身旁'}
      valuePoints={[
        { icon: <IconLock size={22} />, title: '安全重置', description: '验证身份，设置新密码' },
        { icon: <IconArrowLeft size={22} />, title: '随时找回', description: '忘记密码也不怕' },
      ]}
      headerAction={
        <span className={styles.headerAction}>
          想起密码了？<Link to="/login">返回登录</Link>
        </span>
      }
    >
      <div className={styles.heading}>
        <h2 className={styles.cardTitle}>重置密码</h2>
        <p className={styles.cardSubtitle}>请输入您的学号或邮箱，验证身份后设置新密码</p>
      </div>

      {formError ? <FormAlert tone="error">{formError}</FormAlert> : null}
      {notice ? <FormAlert tone="info">{notice}</FormAlert> : null}

      <form className={styles.form} onSubmit={handleSubmit} noValidate>
        <FormField
          label="学号 / 邮箱"
          name="identifier"
          autoComplete="username"
          placeholder="请输入学号或邮箱"
          icon={<IconKey size={18} />}
          value={values.identifier}
          error={errorOf('identifier')}
          onChange={(e) => setValue('identifier', e.target.value)}
        />

        <FormField
          label="验证码"
          name="code"
          inputMode="numeric"
          autoComplete="one-time-code"
          maxLength={6}
          placeholder="请输入 6 位验证码"
          value={values.code}
          error={errorOf('code')}
          onChange={(e) => setValue('code', e.target.value.replace(/\D/g, ''))}
          addon={
            <button
              type="button"
              className={styles.codeButton}
              onClick={() => void handleSendCode()}
              disabled={sending || cooldown > 0}
            >
              {cooldown > 0 ? `${cooldown}s 后重发` : sending ? '发送中…' : '获取验证码'}
            </button>
          }
        />

        <PasswordField
          label="新密码"
          name="password"
          autoComplete="new-password"
          placeholder="请输入新密码"
          hint="8-64 位，需同时包含字母和数字"
          icon={<IconLock size={18} />}
          value={values.password}
          error={errorOf('password')}
          onChange={(e) => setValue('password', e.target.value)}
        />

        <PasswordField
          label="确认新密码"
          name="confirmPassword"
          autoComplete="new-password"
          placeholder="请再次输入新密码"
          value={values.confirmPassword}
          error={errorOf('confirmPassword')}
          onChange={(e) => setValue('confirmPassword', e.target.value)}
        />

        <SubmitButton loading={submitting} loadingText="正在重置…">
          重置密码
        </SubmitButton>
      </form>

      <p className={styles.footerLink}>
        想起密码了？<Link to="/login">返回登录</Link>
      </p>
    </AuthLayout>
  );
}
