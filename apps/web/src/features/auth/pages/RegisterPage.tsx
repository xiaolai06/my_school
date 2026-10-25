import { useCallback, type FormEvent } from 'react';
import { Link, useNavigate } from 'react-router-dom';

import { registerSchema, toFieldErrors } from '@orulink/shared';

import { AuthLayout } from '@/components/AuthLayout.js';
import { FormField, PasswordField } from '@/components/FormField.js';
import { IconBolt, IconCap, IconCheck, IconGrid, IconKey, IconMail, IconPhone, IconUser } from '@/components/Icons.js';
import { FormAlert, SubmitButton } from '@/components/SubmitButton.js';
import { authApi } from '@/features/auth/api.js';
import { useAuth } from '@/features/auth/auth-context.js';
import { useAsyncSubmit } from '@/lib/useAsyncSubmit.js';
import { useFormState, useFormValidation } from '@/lib/useForm.js';
import styles from '@/styles/auth-form.module.css';

/**
 * 注册页。
 *
 * 与登录页共享校园场景，标签与输入框横向对齐，压缩无效留白。
 */
export function RegisterPage() {
  const navigate = useNavigate();
  const { acceptSession } = useAuth();

  const { values, setValue, touched, markTouched } = useFormState({
    name: '',
    studentNo: '',
    email: '',
    phone: '',
    password: '',
    confirmPassword: '',
    agreedToTerms: false,
  });

  /** 合并 schema 校验与「两次密码一致」这一跨字段规则。 */
  const clientErrors = useFormValidation({
    schema: registerSchema,
    value: values,
    touched,
    confirmPassword: { password: values.password, confirmPassword: values.confirmPassword },
  });

  const action = useCallback(
    async (input: Parameters<typeof authApi.register>[0], signal: AbortSignal) => {
      const session = await authApi.register(input, signal);
      signal.throwIfAborted();
      acceptSession(session);
      navigate('/app', { replace: true });
    },
    [acceptSession, navigate],
  );

  const { submitting, formError, fieldErrors, submit, setFieldErrors } = useAsyncSubmit(action);

  const errorOf = (field: string): string | undefined => clientErrors[field] ?? fieldErrors[field];

  const handleSubmit = (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    markTouched();

    if (values.password !== values.confirmPassword) {
      setFieldErrors({ confirmPassword: '两次输入的密码不一致' });
      return;
    }

    const parsed = registerSchema.safeParse(values);
    if (!parsed.success) {
      setFieldErrors(toFieldErrors(parsed.error));
      return;
    }
    void submit(parsed.data);
  };

  return (
    <AuthLayout
      pageTitle="注册账号"
      variant="register"
      appearance="campus"
      showEncouragement={false}
      background="authCampus"
      robot="robotAuth"
      topSlogan="让校园生活更智能 · 更高效 · 更美好"
      title={
        <>
          智能伙伴，
          <br />
          <span>开启校园新篇章</span>
        </>
      }
      subtitle="用 AI 连接校园，陪你从容开启每一天。"
      speech="校园新地图，陪你慢慢解锁。"
      speechTitle="新同学，搭个伴吧！"
      handwritten={'翻开校园的新一页，\n遇见更多可能'}
      valuePoints={[
        { icon: <IconCap size={22} />, title: '学习更高效', description: '课程、提醒、建议' },
        { icon: <IconGrid size={22} />, title: '校园更便捷', description: '资讯、指南、服务' },
        { icon: <IconBolt size={22} />, title: '成长更精彩', description: '活动、资源、陪伴' },
      ]}
      headerAction={
        <span className={styles.headerAction}>
          已有账号？<Link to="/login">去登录</Link>
        </span>
      }
    >
      <div className={styles.heading}>
        <h2 className={styles.cardTitle}>注册账号</h2>
        <p className={styles.cardSubtitle}>加入拾光校园，开启你的智能校园生活</p>
      </div>

      {formError ? <FormAlert tone="error">{formError}</FormAlert> : null}

      <form className={styles.form} onSubmit={handleSubmit} noValidate>
        <FormField
          layout="inline"
          label="姓名"
          name="name"
          autoComplete="name"
          placeholder="请输入真实姓名"
          icon={<IconUser size={18} />}
          value={values.name}
          error={errorOf('name')}
          onChange={(e) => setValue('name', e.target.value)}
        />

        <FormField
          layout="inline"
          label="学号"
          name="studentNo"
          inputMode="numeric"
          autoComplete="off"
          placeholder="请输入你的学号"
          icon={<IconKey size={18} />}
          value={values.studentNo}
          error={errorOf('studentNo')}
          onChange={(e) => setValue('studentNo', e.target.value)}
        />

        <FormField
          layout="inline"
          label="邮箱"
          name="email"
          type="email"
          inputMode="email"
          autoComplete="email"
          placeholder="请输入常用邮箱"
          icon={<IconMail size={18} />}
          value={values.email}
          error={errorOf('email')}
          onChange={(e) => setValue('email', e.target.value)}
        />

        <FormField
          layout="inline"
          label="手机号"
          name="phone"
          type="tel"
          inputMode="tel"
          autoComplete="tel"
          placeholder="请输入 11 位手机号码"
          icon={<IconPhone size={18} />}
          value={values.phone}
          error={errorOf('phone')}
          onChange={(e) => setValue('phone', e.target.value)}
        />

        <PasswordField
          layout="inline"
          label="设置密码"
          name="password"
          autoComplete="new-password"
          placeholder="请输入 8–64 位密码"
          hint="8-64 位，需同时包含字母和数字"
          value={values.password}
          error={errorOf('password')}
          onChange={(e) => setValue('password', e.target.value)}
        />

        <PasswordField
          layout="inline"
          label="确认密码"
          name="confirmPassword"
          autoComplete="new-password"
          placeholder="请再次输入密码"
          value={values.confirmPassword}
          error={errorOf('confirmPassword')}
          onChange={(e) => setValue('confirmPassword', e.target.value)}
        />

        <label className={`${styles.checkbox} ${styles.terms}`}>
          <input
            type="checkbox"
            checked={values.agreedToTerms}
            onChange={(e) => setValue('agreedToTerms', e.target.checked)}
          />
          <span className={styles.checkboxBox} aria-hidden="true">
            <IconCheck size={12} />
          </span>
          <span className={styles.termsText}>
            我已阅读并同意
            <a href="#terms" onClick={(e) => e.stopPropagation()}>
              《用户协议》
            </a>
            与
            <a href="#privacy" onClick={(e) => e.stopPropagation()}>
              《隐私政策》
            </a>
          </span>
        </label>

        <SubmitButton loading={submitting} loadingText="正在创建账号…">
          注册
        </SubmitButton>
      </form>

      <p className={styles.footerLink}>
        已有账号？<Link to="/login">去登录</Link>
      </p>
    </AuthLayout>
  );
}
