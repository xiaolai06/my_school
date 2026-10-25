import { Component, type ErrorInfo, type ReactNode } from 'react';

interface Props {
  children: ReactNode;
}

interface State {
  error: Error | null;
}

/**
 * 全局错误边界。
 *
 * 认证流程中任何一个组件抛错都不应让整页白屏 —— 至少要给出可重试的出口。
 */
export class AppErrorBoundary extends Component<Props, State> {
  override state: State = { error: null };

  static getDerivedStateFromError(error: Error): State {
    return { error };
  }

  override componentDidCatch(error: Error, info: ErrorInfo): void {
    // 生产环境应上报到监控平台；此处至少保留到控制台便于排查
    console.error('渲染异常', error, info.componentStack);
  }

  private readonly handleReset = (): void => {
    // 重新取得页面及依赖，避免在同一份损坏的模块状态上再次渲染。
    window.location.reload();
  };

  override render(): ReactNode {
    const { error } = this.state;
    if (!error) return this.props.children;

    return (
      <div
        style={{
          display: 'flex',
          flexDirection: 'column',
          alignItems: 'center',
          justifyContent: 'center',
          minHeight: '100vh',
          gap: 'var(--space-4)',
          padding: 'var(--space-8)',
          textAlign: 'center',
        }}
      >
        <h1 style={{ fontSize: 'var(--font-size-2xl)', color: 'var(--color-text)' }}>页面出了点问题</h1>
        <p style={{ color: 'var(--color-text-body)', maxWidth: 480, fontSize: 16, lineHeight: 1.8 }}>
          页面未能正常加载，请重新加载后再试。若已经登录，会尝试恢复你的会话。
        </p>
        <div style={{ display: 'flex', gap: 'var(--space-3)' }}>
          <button
            type="button"
            onClick={this.handleReset}
            style={{
              padding: '10px 20px',
              borderRadius: 'var(--radius-md)',
              background: 'var(--color-primary)',
              color: '#fff',
              fontWeight: 600,
            }}
          >
            重新加载
          </button>
          <a
            href="/login"
            style={{
              padding: '10px 20px',
              borderRadius: 'var(--radius-md)',
              background: 'var(--color-surface)',
              color: 'var(--color-text-body)',
              border: '1px solid var(--color-border)',
              textDecoration: 'none',
            }}
          >
            返回登录
          </a>
        </div>
        {import.meta.env.DEV ? (
          <details style={{ maxWidth: 600, fontSize: 14, color: 'var(--color-text-body)', overflowWrap: 'anywhere' }}>
            <summary style={{ cursor: 'pointer' }}>错误详情</summary>
            <p style={{ marginTop: 12 }}>{error.message}</p>
          </details>
        ) : null}
      </div>
    );
  }
}
