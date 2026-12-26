import React, { useEffect, useMemo, useState } from 'react';
import { getVersion } from '@tauri-apps/api/app';
import { invoke } from '@tauri-apps/api/core';
import { join } from '@tauri-apps/api/path';
import { open } from '@tauri-apps/plugin-dialog';
import {
  AlertCircle,
  BookOpenText,
  Check,
  CheckCircle2,
  FolderDown,
  FolderUp,
  HardDrive,
  Minus,
  Palette,
  Plus,
  RotateCcw,
  Trash2,
  X,
} from 'lucide-react';
import { listReferencedImageRefs } from '../services/db';
import { isDesktop } from '../services/library';
import type {
  ReaderFont,
  ReaderSettings,
  ReaderTheme,
  ResolvedReaderTheme,
} from '../types';
import { cleanupOrphanImages } from '../utils/imageStore';
import { useIsMobileLayout } from '../utils/platform';

interface SettingsPanelProps {
  open: boolean;
  settings: ReaderSettings;
  resolvedTheme: ResolvedReaderTheme;
  defaults: ReaderSettings;
  onClose: () => void;
  onChange: (patch: Partial<ReaderSettings>) => void;
}

type SettingsTab = 'appearance' | 'reading' | 'storage';

const THEMES: { value: ReaderTheme; label: string; bg: string; fg: string }[] = [
  { value: 'system', label: '跟随系统', bg: '#ffffff', fg: '#09090b' },
  { value: 'light', label: '浅色', bg: '#ffffff', fg: '#09090b' },
  { value: 'paper', label: '素纸', bg: '#f4f1eb', fg: '#272b2c' },
  { value: 'sepia', label: '护眼', bg: '#f6eedc', fg: '#3a342a' },
  { value: 'ink', label: '松墨', bg: '#1c2325', fg: '#d6dbd9' },
  { value: 'dark', label: '深色', bg: '#09090b', fg: '#fafafa' },
];

const FONTS: { value: ReaderFont; label: string; stack: string }[] = [
  {
    value: 'system',
    label: '系统默认',
    stack: "'Inter', -apple-system, BlinkMacSystemFont, 'PingFang SC', sans-serif",
  },
  { value: 'serif', label: '宋体', stack: "'Songti SC', 'Noto Serif SC', SimSun, serif" },
  {
    value: 'sans',
    label: '黑体',
    stack: "'PingFang SC', 'Noto Sans SC', 'Heiti SC', sans-serif",
  },
];

export const SettingsPanel: React.FC<SettingsPanelProps> = ({
  open: isOpen,
  settings,
  resolvedTheme,
  defaults,
  onClose,
  onChange,
}) => {
  const isMobile = useIsMobileLayout();
  const desktopRuntime = isDesktop();
  const [activeTab, setActiveTab] = useState<SettingsTab>('appearance');
  const [appVersion, setAppVersion] = useState<string | null>(null);
  const [backupStatus, setBackupStatus] = useState<{
    kind: 'ok' | 'err';
    text: string;
  } | null>(null);
  const [backupBusy, setBackupBusy] = useState(false);
  const [cleanupStatus, setCleanupStatus] = useState<{
    kind: 'ok' | 'err';
    text: string;
  } | null>(null);
  const [cleanupBusy, setCleanupBusy] = useState(false);

  useEffect(() => {
    if (!desktopRuntime) return;
    let alive = true;
    void getVersion()
      .then((ver) => {
        if (alive) setAppVersion(ver);
      })
      .catch(() => {});
    return () => {
      alive = false;
    };
  }, [desktopRuntime]);

  useEffect(() => {
    if (!isOpen) {
      setBackupStatus(null);
      setCleanupStatus(null);
      return;
    }
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') {
        event.preventDefault();
        event.stopPropagation();
        onClose();
      }
    };
    window.addEventListener('keydown', onKeyDown, true);
    return () => window.removeEventListener('keydown', onKeyDown, true);
  }, [isOpen, onClose]);

  const navItems = useMemo(() => {
    const items: { id: SettingsTab; label: string; icon: React.ReactNode }[] = [
      {
        id: 'appearance',
        label: '外观与排版',
        icon: <Palette size={15} strokeWidth={1.6} />,
      },
      {
        id: 'reading',
        label: '阅读与标注',
        icon: <BookOpenText size={15} strokeWidth={1.6} />,
      },
    ];
    if (desktopRuntime) {
      items.push({
        id: 'storage',
        label: '数据与存储',
        icon: <HardDrive size={15} strokeWidth={1.6} />,
      });
    }
    return items;
  }, [desktopRuntime]);

  const isModified = useMemo(() => {
    return (
      settings.theme !== defaults.theme ||
      settings.fontFamily !== defaults.fontFamily ||
      settings.fontSize !== defaults.fontSize ||
      Math.abs(settings.lineHeight - defaults.lineHeight) > 0.001 ||
      settings.bookWidth !== defaults.bookWidth ||
      (settings.showFloatingTocTitle !== false) !==
        (defaults.showFloatingTocTitle !== false) ||
      (settings.textJustify !== false) !== (defaults.textJustify !== false) ||
      (settings.pdfDarkInvert !== false) !== (defaults.pdfDarkInvert !== false) ||
      (settings.showAnnotatorShortcuts !== false) !==
        (defaults.showAnnotatorShortcuts !== false)
    );
  }, [settings, defaults]);

  if (!isOpen) return null;

  const activeFontStack =
    FONTS.find((f) => f.value === settings.fontFamily)?.stack ?? FONTS[0].stack;
  const activeThemeMeta =
    THEMES.find((t) => t.value === resolvedTheme) ?? THEMES[1];

  const stepFontSize = (delta: number) => {
    const next = Math.min(22, Math.max(13, settings.fontSize + delta));
    onChange({ fontSize: next });
  };

  const stepLineHeight = (delta: number) => {
    const next =
      Math.round(Math.min(2.4, Math.max(1.4, settings.lineHeight + delta)) * 100) / 100;
    onChange({ lineHeight: next });
  };

  const handleReset = () => {
    onChange({
      ...defaults,
      textJustify: true,
      pdfDarkInvert: true,
      showFloatingTocTitle: true,
      showAnnotatorShortcuts: true,
    });
  };

  const handleBackupLibrary = async () => {
    setBackupBusy(true);
    setBackupStatus(null);
    try {
      const selected = await open({
        title: '选择存放整库备份的文件夹',
        directory: true,
        multiple: false,
      });
      if (!selected || Array.isArray(selected)) return;
      const now = new Date();
      const stamp = `${now.getFullYear()}${String(now.getMonth() + 1).padStart(2, '0')}${String(
        now.getDate()
      ).padStart(2, '0')}-${String(now.getHours()).padStart(2, '0')}${String(
        now.getMinutes()
      ).padStart(2, '0')}`;
      const targetDir = await join(selected, `ReadingBook-Backup-${stamp}`);
      await invoke<string>('export_library_backup', { targetDir });
      setBackupStatus({
        kind: 'ok',
        text: `已保存至 ReadingBook-Backup-${stamp}`,
      });
    } catch (err) {
      setBackupStatus({
        kind: 'err',
        text: err instanceof Error ? err.message : String(err),
      });
    } finally {
      setBackupBusy(false);
    }
  };

  const handleRestoreLibrary = async () => {
    setBackupBusy(true);
    setBackupStatus(null);
    try {
      const selected = await open({
        title: '选择之前导出的 ReadingBook 备份文件夹',
        directory: true,
        multiple: false,
      });
      if (!selected || Array.isArray(selected)) return;
      await invoke('restore_library_backup', { sourceDir: selected });
      setBackupStatus({ kind: 'ok', text: '恢复完成，正在重新加载书库…' });
      window.setTimeout(() => {
        window.location.reload();
      }, 650);
    } catch (err) {
      setBackupStatus({
        kind: 'err',
        text: err instanceof Error ? err.message : String(err),
      });
    } finally {
      setBackupBusy(false);
    }
  };

  const handleCleanupOrphanImages = async () => {
    setCleanupBusy(true);
    setCleanupStatus(null);
    try {
      const { ids, filenames } = await listReferencedImageRefs();
      const { removedDiskFiles, removedIdbRecords } = await cleanupOrphanImages(
        ids,
        filenames,
        { minAgeMs: 5_000 }
      );
      const total = removedDiskFiles + removedIdbRecords;
      setCleanupStatus({
        kind: 'ok',
        text:
          total > 0
            ? `已清理 ${total} 个未引用的冗余图片`
            : '当前没有未引用的冗余图片',
      });
    } catch (err) {
      setCleanupStatus({
        kind: 'err',
        text: err instanceof Error ? err.message : String(err),
      });
    } finally {
      setCleanupBusy(false);
    }
  };

  return (
    <div className="settings-backdrop" onClick={onClose}>
      <div
        className={`settings-shell ${isMobile ? 'is-sheet' : ''}`}
        role="dialog"
        aria-modal="true"
        aria-label="设置"
        onClick={(event) => event.stopPropagation()}
      >
        {isMobile && <div className="settings-shell__handle" aria-hidden="true" />}

        <header className="settings-shell__header">
          <h2 className="settings-shell__title">设置</h2>
          <div className="settings-shell__header-right">
            {isMobile && isModified && (
              <button
                type="button"
                className="settings-shell__reset-inline"
                onClick={handleReset}
              >
                <RotateCcw size={13} strokeWidth={1.6} />
                <span>恢复默认</span>
              </button>
            )}
            <button
              type="button"
              className="topbar__icon-btn"
              title="关闭 (Esc)"
              aria-label="关闭设置"
              onClick={onClose}
            >
              <X size={15} strokeWidth={1.6} />
            </button>
          </div>
        </header>

        {isMobile && (
          <nav className="settings-mobile-tabs" aria-label="设置分类">
            {navItems.map((item) => (
              <button
                key={item.id}
                type="button"
                className={`settings-mobile-tabs__item ${
                  activeTab === item.id ? 'is-active' : ''
                }`}
                onClick={() => setActiveTab(item.id)}
              >
                {item.label}
              </button>
            ))}
          </nav>
        )}

        <div className="settings-shell__main">
          {!isMobile && (
            <aside className="settings-sidebar" aria-label="设置分类">
              <nav className="settings-sidebar__nav">
                {navItems.map((item) => (
                  <button
                    key={item.id}
                    type="button"
                    className={`settings-sidebar__item ${
                      activeTab === item.id ? 'is-active' : ''
                    }`}
                    onClick={() => setActiveTab(item.id)}
                  >
                    <span className="settings-sidebar__icon">{item.icon}</span>
                    <span>{item.label}</span>
                  </button>
                ))}
              </nav>

              <div className="settings-sidebar__bottom">
                <button
                  type="button"
                  className="settings-sidebar__reset"
                  disabled={!isModified}
                  onClick={handleReset}
                >
                  <RotateCcw size={13} strokeWidth={1.6} />
                  <span>恢复默认</span>
                </button>
                {appVersion && (
                  <div className="settings-sidebar__version">
                    ReadingBook v{appVersion}
                  </div>
                )}
              </div>
            </aside>
          )}

          <div className="settings-content">
            {activeTab === 'appearance' && (
              <div className="settings-pane">
                {/* Live Reading Specimen */}
                <div
                  className="settings-specimen"
                  style={{
                    background: activeThemeMeta.bg,
                    color: activeThemeMeta.fg,
                  }}
                >
                  <p
                    className="settings-specimen__body"
                    style={{
                      fontFamily: activeFontStack,
                      fontSize: `${settings.fontSize}px`,
                      lineHeight: settings.lineHeight,
                      textAlign: settings.textJustify !== false ? 'justify' : 'left',
                    }}
                  >
                    阅读不是被动接收，而是在字里行间建立属于自己的思考网络。把关键段落留在左侧，把追问与推演展开在右侧画布。
                  </p>
                  <div className="settings-specimen__meta">
                    <span>
                      {FONTS.find((f) => f.value === settings.fontFamily)?.label}
                    </span>
                    <span aria-hidden="true">·</span>
                    <span>{settings.fontSize}px</span>
                    <span aria-hidden="true">·</span>
                    <span>行高 {settings.lineHeight.toFixed(2)}</span>
                  </div>
                </div>

                {/* Theme Section */}
                <section className="settings-group">
                  <div className="settings-group__head">
                    <h3 className="settings-group__title">外观主题</h3>
                    {settings.theme === 'system' && (
                      <span className="settings-group__meta">
                        当前为{resolvedTheme === 'dark' ? '深色' : '浅色'}
                      </span>
                    )}
                  </div>
                  <div className="settings-themes">
                    {THEMES.map((theme) => {
                      const active = settings.theme === theme.value;
                      const isSystem = theme.value === 'system';
                      return (
                        <button
                          key={theme.value}
                          type="button"
                          className={`settings-theme-tile ${active ? 'is-active' : ''}`}
                          onClick={() => onChange({ theme: theme.value })}
                        >
                          <span
                            className={`settings-theme-tile__swatch ${
                              isSystem ? 'is-system' : ''
                            }`}
                            style={
                              isSystem
                                ? undefined
                                : { background: theme.bg, color: theme.fg }
                            }
                          >
                            {isSystem ? (
                              <span
                                className="settings-theme-tile__split"
                                aria-hidden="true"
                              >
                                <span className="is-light">A</span>
                                <span className="is-dark">a</span>
                              </span>
                            ) : (
                              'Aa'
                            )}
                            {active && (
                              <span className="settings-theme-tile__check">
                                <Check size={9} strokeWidth={2.5} />
                              </span>
                            )}
                          </span>
                          <span className="settings-theme-tile__label">
                            {theme.label}
                          </span>
                        </button>
                      );
                    })}
                  </div>
                </section>

                {/* Typography Section */}
                <section className="settings-group">
                  <div className="settings-group__head">
                    <h3 className="settings-group__title">字体与版式</h3>
                  </div>

                  <div className="settings-list">
                    <div className="settings-item">
                      <div className="settings-item__info">
                        <div className="settings-item__label">正文字体</div>
                      </div>
                      <div className="settings-segmented" role="radiogroup" aria-label="正文字体">
                        {FONTS.map((font) => (
                          <button
                            key={font.value}
                            type="button"
                            role="radio"
                            aria-checked={settings.fontFamily === font.value}
                            className={`settings-segmented__btn ${
                              settings.fontFamily === font.value ? 'is-active' : ''
                            }`}
                            style={{ fontFamily: font.stack }}
                            onClick={() => onChange({ fontFamily: font.value })}
                          >
                            {font.label}
                          </button>
                        ))}
                      </div>
                    </div>

                    <div className="settings-item">
                      <div className="settings-item__info">
                        <div className="settings-item__label">正文字号</div>
                      </div>
                      <div className="settings-slider-ctrl">
                        <button
                          type="button"
                          className="settings-step"
                          aria-label="减小字号"
                          disabled={settings.fontSize <= 13}
                          onClick={() => stepFontSize(-1)}
                        >
                          <Minus size={12} strokeWidth={1.75} />
                        </button>
                        <input
                          type="range"
                          className="settings-slider"
                          min={13}
                          max={22}
                          step={1}
                          value={settings.fontSize}
                          onChange={(event) =>
                            onChange({ fontSize: Number(event.target.value) })
                          }
                        />
                        <button
                          type="button"
                          className="settings-step"
                          aria-label="增大字号"
                          disabled={settings.fontSize >= 22}
                          onClick={() => stepFontSize(1)}
                        >
                          <Plus size={12} strokeWidth={1.75} />
                        </button>
                        <span className="settings-value">{settings.fontSize}px</span>
                      </div>
                    </div>

                    <div className="settings-item">
                      <div className="settings-item__info">
                        <div className="settings-item__label">段落行高</div>
                      </div>
                      <div className="settings-slider-ctrl">
                        <button
                          type="button"
                          className="settings-step"
                          aria-label="减小行高"
                          disabled={settings.lineHeight <= 1.4}
                          onClick={() => stepLineHeight(-0.05)}
                        >
                          <Minus size={12} strokeWidth={1.75} />
                        </button>
                        <input
                          type="range"
                          className="settings-slider"
                          min={1.4}
                          max={2.4}
                          step={0.05}
                          value={settings.lineHeight}
                          onChange={(event) =>
                            onChange({ lineHeight: Number(event.target.value) })
                          }
                        />
                        <button
                          type="button"
                          className="settings-step"
                          aria-label="增大行高"
                          disabled={settings.lineHeight >= 2.4}
                          onClick={() => stepLineHeight(0.05)}
                        >
                          <Plus size={12} strokeWidth={1.75} />
                        </button>
                        <span className="settings-value">
                          {settings.lineHeight.toFixed(2)}
                        </span>
                      </div>
                    </div>

                    {!isMobile && (
                      <div className="settings-item">
                        <div className="settings-item__info">
                          <div className="settings-item__label">书页宽度</div>
                          <div className="settings-item__desc">
                            阅读时也可直接拖拽书页右边缘调整
                          </div>
                        </div>
                        <div className="settings-slider-ctrl">
                          <input
                            type="range"
                            className="settings-slider"
                            min={380}
                            max={900}
                            step={10}
                            value={settings.bookWidth}
                            onChange={(event) =>
                              onChange({ bookWidth: Number(event.target.value) })
                            }
                          />
                          <span className="settings-value">{settings.bookWidth}px</span>
                        </div>
                      </div>
                    )}
                  </div>
                </section>
              </div>
            )}

            {activeTab === 'reading' && (
              <div className="settings-pane">
                <section className="settings-group">
                  <div className="settings-group__head">
                    <h3 className="settings-group__title">阅读界面</h3>
                  </div>

                  <div className="settings-list">
                    <div className="settings-item">
                      <div className="settings-item__info">
                        <div className="settings-item__label">顶栏显示当前章节</div>
                        <div className="settings-item__desc">
                          在书名下方展示所在章节标题，翻页时自动更新
                        </div>
                      </div>
                      <button
                        type="button"
                        role="switch"
                        aria-checked={settings.showFloatingTocTitle !== false}
                        className={`settings-switch ${
                          settings.showFloatingTocTitle !== false ? 'is-on' : ''
                        }`}
                        onClick={() =>
                          onChange({
                            showFloatingTocTitle: settings.showFloatingTocTitle === false,
                          })
                        }
                      >
                        <span className="settings-switch__thumb" />
                      </button>
                    </div>

                    <div className="settings-item">
                      <div className="settings-item__info">
                        <div className="settings-item__label">正文两端对齐</div>
                        <div className="settings-item__desc">
                          长段中文左右边缘齐整，关闭后恢复左对齐
                        </div>
                      </div>
                      <button
                        type="button"
                        role="switch"
                        aria-checked={settings.textJustify !== false}
                        className={`settings-switch ${
                          settings.textJustify !== false ? 'is-on' : ''
                        }`}
                        onClick={() =>
                          onChange({
                            textJustify: settings.textJustify === false,
                          })
                        }
                      >
                        <span className="settings-switch__thumb" />
                      </button>
                    </div>

                    <div className="settings-item">
                      <div className="settings-item__info">
                        <div className="settings-item__label">深色模式 PDF 反色</div>
                        <div className="settings-item__desc">
                          暗色主题下将白底 PDF 反色为柔和暗底，减轻夜间眩光
                        </div>
                      </div>
                      <button
                        type="button"
                        role="switch"
                        aria-checked={settings.pdfDarkInvert !== false}
                        className={`settings-switch ${
                          settings.pdfDarkInvert !== false ? 'is-on' : ''
                        }`}
                        onClick={() =>
                          onChange({
                            pdfDarkInvert: settings.pdfDarkInvert === false,
                          })
                        }
                      >
                        <span className="settings-switch__thumb" />
                      </button>
                    </div>
                  </div>
                </section>

                {!isMobile && (
                  <section className="settings-group">
                    <div className="settings-group__head">
                      <h3 className="settings-group__title">图片标注</h3>
                    </div>

                    <div className="settings-list">
                      <div className="settings-item">
                        <div className="settings-item__info">
                          <div className="settings-item__label">默认显示快捷键说明</div>
                          <div className="settings-item__desc">
                            打开图片标注时在右侧悬浮提示，随时可按 ? 切换
                          </div>
                        </div>
                        <button
                          type="button"
                          role="switch"
                          aria-checked={settings.showAnnotatorShortcuts !== false}
                          className={`settings-switch ${
                            settings.showAnnotatorShortcuts !== false ? 'is-on' : ''
                          }`}
                          onClick={() =>
                            onChange({
                              showAnnotatorShortcuts:
                                settings.showAnnotatorShortcuts === false,
                            })
                          }
                        >
                          <span className="settings-switch__thumb" />
                        </button>
                      </div>
                    </div>
                  </section>
                )}
              </div>
            )}

            {activeTab === 'storage' && desktopRuntime && (
              <div className="settings-pane">
                {!isMobile && (
                  <section className="settings-group">
                    <div className="settings-group__head">
                      <h3 className="settings-group__title">整库备份</h3>
                    </div>

                    <div className="settings-list">
                      <div className="settings-item">
                        <div className="settings-item__info">
                          <div className="settings-item__label">导出整库备份</div>
                          <div className="settings-item__desc">
                            包含全部书籍文件、批注数据库与卡片附图，便于换机迁移
                          </div>
                        </div>
                        <button
                          type="button"
                          className="settings-action-btn"
                          disabled={backupBusy}
                          onClick={() => void handleBackupLibrary()}
                        >
                          <FolderDown size={14} strokeWidth={1.6} />
                          <span>导出备份</span>
                        </button>
                      </div>

                      <div className="settings-item">
                        <div className="settings-item__info">
                          <div className="settings-item__label">从备份恢复</div>
                          <div className="settings-item__desc">
                            选择此前导出的备份文件夹，恢复完成后将自动重载书库
                          </div>
                        </div>
                        <button
                          type="button"
                          className="settings-action-btn"
                          disabled={backupBusy}
                          onClick={() => void handleRestoreLibrary()}
                        >
                          <FolderUp size={14} strokeWidth={1.6} />
                          <span>选择恢复</span>
                        </button>
                      </div>
                    </div>

                    {backupStatus && (
                      <div
                        className={`settings-inline-status ${
                          backupStatus.kind === 'err' ? 'is-error' : 'is-ok'
                        }`}
                        role="status"
                      >
                        {backupStatus.kind === 'err' ? (
                          <AlertCircle size={13} strokeWidth={1.75} />
                        ) : (
                          <CheckCircle2 size={13} strokeWidth={1.75} />
                        )}
                        <span>{backupStatus.text}</span>
                      </div>
                    )}
                  </section>
                )}

                <section className="settings-group">
                  <div className="settings-group__head">
                    <h3 className="settings-group__title">存储维护</h3>
                  </div>

                  <div className="settings-list">
                    <div className="settings-item">
                      <div className="settings-item__info">
                        <div className="settings-item__label">清理未引用图片</div>
                        <div className="settings-item__desc">
                          移除同步或异常退出残留的孤儿图片，应用启动时也会自动清理
                        </div>
                      </div>
                      <button
                        type="button"
                        className="settings-action-btn"
                        disabled={cleanupBusy}
                        onClick={() => void handleCleanupOrphanImages()}
                      >
                        <Trash2 size={14} strokeWidth={1.6} />
                        <span>{cleanupBusy ? '清理中…' : '立即清理'}</span>
                      </button>
                    </div>
                  </div>

                  {cleanupStatus && (
                    <div
                      className={`settings-inline-status ${
                        cleanupStatus.kind === 'err' ? 'is-error' : 'is-ok'
                      }`}
                      role="status"
                    >
                      {cleanupStatus.kind === 'err' ? (
                        <AlertCircle size={13} strokeWidth={1.75} />
                      ) : (
                        <CheckCircle2 size={13} strokeWidth={1.75} />
                      )}
                      <span>{cleanupStatus.text}</span>
                    </div>
                  )}
                </section>
              </div>
            )}
          </div>
        </div>
      </div>
    </div>
  );
};
