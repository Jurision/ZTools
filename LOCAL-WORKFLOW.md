# 本机 ZTools 迭代流程

基线为上游 v3.2.0；正式使用版仍在 `%LOCALAPPDATA%\Programs\ZTools`。开发目录和 `.local-work` 产物互相独立。不要直接执行旧的 `pnpm dev:clean`/`pnpm kill`，它会影响其他 Electron 进程。

## 日常修改

1. 在 `codex/` 功能分支修改，需求依据 `LOCAL-DEVELOPMENT-PLAN.md` 和原开发需求清单。
2. 后台验证：`pwsh -File scripts/local/verify.ps1`。首次可加 `-InstallDependencies`。
3. 验证会跑类型检查、单元测试和源码 Electron 隔离测试；不会为了测试打安装包，不使用真实 `.ztools`。后台测试必须设置专用的测试标识和临时数据目录，不能注册全局鼠标钩子或抢占前台。
4. 发布准备：`pwsh -File scripts/local/stage.ps1 -SkipVerify`。它校验源码指纹与验证结果一致，构建便携发布目录及计算稿纸插件 ZIP；原安装不会被覆盖。源码有变化必须重新验证。
5. 查看待切换版本：`pwsh -File scripts/local/switch-release.ps1`，默认仅预览。

## 切换与回退

本机默认在完整验证、打包及预览后自动切换。将已校验的版本目录复制到同级 ZTools-dev 的 .local-work/releases 后，在 ZTools-unified 运行 `pwsh -File scripts/local/switch-release.ps1 -UseDevReleases -ReleasePath <复制后的绝对路径> -Action Activate -ManagedUpdate`。只有带 update-quit-v1.txt 的运行版本支持后台正常退出，旧版首次过渡需走托盘退出。正常更新无需等待用户回复，遇到编辑中、独立窗口、异常退出或备份校验失败时停止，不强杀。脚本在新版启动后核对进程和 Run，另核对快捷方式、发送到和运行日志。

普通切换仍需先正常退出 ZTools；未传 -ManagedUpdate 不自动请求退出或改自启。

- `pwsh -File scripts/local/switch-release.ps1 -Action Activate`：复制已关闭的 `.ztools` 到 `.local-work/backups` 后启动本地版。原安装文件保留不动。不会自动改 Windows 自启项。
- `pwsh -File scripts/local/switch-release.ps1 -UseDevReleases -Action Rollback` 会校验并切换到上一份定制版，先正常退出并备份当前资料。当前数据继续使用。只有明确要求启动官方版时才使用 -Action Official。
- 新版启动后至少观察 6 秒，核对进程、初始化完成记录和自启项。启动失败时恢复受管入口并重启上一版。检测到其他安装正在运行、拒绝正常退出或自启被第三方修改时停止，禁止强杀。
- `pwsh -File scripts/local/storage-preview.ps1` 只读统计两个工作区。各自保留最近三个版本、五个备份，额外保护当前版本、上一版和最近打包目标。review 表示仍需核对其他引用，不能直接当作可删除清单。目录大小按文件逻辑长度统计，不跨重解析点。
- Windows 超级面板只通过辅助功能接口和资源管理器选区读取上下文。密码框、超时、无障碍接口不可用时仅显示收藏。不会通过复制图片或文本探测选区。
- Windows regression 工作流在 main 推送、目标分支为 main 的 PR 和手动运行时执行。原版计算稿纸私有文件仅在本机验证，CI 不获取、上传或发布它。
- 备份恢复需要明确选择时间点；不要把“回退程序”误当成“回退个人数据”。

激活时会在启动进程前更新已有的受管理 ZTools 快捷方式（原安装或本仓库 release 目标），避免新进程索引到旧目标；恢复副本位于该次备份目录中的 `managed-shortcut-*.lnk` 和 `managed-shortcuts.json`。开机自启仍须单独核对。

## 首次迁移“最新安装”记录（可选）

适合当前设备已有两份以上本地备份、且尚无独立安装历史的场景。先执行 `node scripts/local/prepare-install-history.cjs .local-work/backups "$HOME/.ztools" --registry --review`。默认只取系统盘上的目录时间，可按需附加 `--volume=D:` 指定本机固定盘。脚本只读最近 100 天快照里的设备应用清单与商店版本、当前搜索排除规则和 Windows 登记信息。`--review` 只在本机终端显示核对明细，避免将终端输出提交。

名单核对无误后，同一命令加 `--seed` 在忽略目录 `.local-work/installation-events` 生成仅含安装标识摘要、状态、日期和版本的迁移文件。已有文件或已经建立正式记录时会拒绝重复生成。迁移文件仅供本机使用，不进入安装包。常规升级无需这一步。

使用 `pwsh -File scripts/local/switch-release.ps1 -SeedInstallHistory` 预览。用户正常退出后，首次激活时附加 `-Action Activate`。先备份，再复制迁移文件。程序核验内容、将完整扫描结果保存到设备库并回读成功后才清理导入副本。后续启动优先使用设备库，原始备份保留。

## 计算稿纸数据

当前版本 `calculation-paper-next` 0.2 保留原版编辑器与计算引擎，仅增加日期历史和自动保存；0.1 的重写界面已停用。同一命名空间保留 0.1 中的记录，不覆盖原版 `calculation-paper` 数据。

0.2.1 将顶部搜索框接入历史侧栏，可搜索稿纸名称、公式、备注与日期；筛选不切换当前稿纸，也不修改已保存内容。独立窗口隐藏重复的插件名称文字，保留图标和窗口控制。插件 ZIP 与主程序分开更新：切换主程序并不会自动替换已安装插件，更新同名插件时须先退出并备份插件目录与设备数据库，保留账号内的稿纸记录。

0.2.3 将右侧历史删除改为点击立即删除、底部 2 秒倒计时撤回，连续删除可整组撤回；删除立即落盘，关闭或重载后撤回入口消失。0.2.2 的内联确认已移除，删除失败保留记录，删除当前或最后一份后提供可用空白稿纸。主搜索框的运算结果改为 Enter 进入稿纸，Ctrl+Enter 或点击复制结果；稿纸编辑器内部按键不变。当前需求完成状态及后续优先级统一见 `docs/requirements-status.md`。

0.2.4 修复删除或切页后的旧输入行失焦回调误删新页输入行；未保存空白占位不提供删除按钮。回归验证必须包含带焦点删除、迟到回调和删除后的继续输入，不能仅用无焦点的 DOM click 代替完整交互。

验证流程调用 `scripts/local/build-paper-history.cjs`，从已缓存的原版 1.4.2 程序包 `.local-work/fixtures/calculation-paper-original.asar` 生成补丁插件，验证时不读取真实 `.ztools`；构建器校验原 bundle 的 SHA256，仅修改三处接入点。原始程序包和生成文件不提交、不发布，仓库仅保存原创扩展与补丁器。首次换机器时须提供相同合法安装副本（可传给构建器作为参数）。

首次迁移时，先只读导出旧插件保存的快照，再由切换脚本通过 PaperStore 导入相同数据格式；0.1 已迁入的记录无需重复导入：

`node scripts/local/export-old-papers.cjs C:\Users\mx-ui\.ztools .local-work/backups/old-papers.json`

导出工具只读取当前账号下 `PLUGIN/calculation-paper/paper/` 记录，不读其他插件，不打印正文，不修改原数据库，不覆盖已有导出。旧插件还在内存中、从未保存的草稿不在导出范围，切换前须在旧插件中先保存。不要将个人导出或 profile 备份提交到 Git。

## 已知边界

独立测试能覆盖搜索逻辑和插件持久化；实际用户切换后仍需简短体验确认。快速翻译使用用户配置的有道或 OpenAI 兼容服务；仅通过显式快捷键翻译，输入或粘贴不自动发送，规则及费用边界见 `docs/quick-search.md`，Ctrl+Shift+T 显式触发仍可用。快捷触发只在启动器内生效。后台开发模式不得用作正式日常启动模式。

Windows 应用索引还会补查 App Paths、安装注册信息及用户 Programs 目录中的图形应用，并排除卸载、更新、辅助程序。未注册且放在任意目录的便携应用仍需通过设置的“本地启动”添加；不声称能发现整块磁盘上的任意程序。

应用宝安装清单及已识别应用的独立启动入口见 `docs/installed-application-inventory.md`。删除桌面快捷方式不再等同于卸载；应用宝包状态、Windows 注册与真实目标文件决定后续收录。源码隔离测试覆盖真实 Windows 快捷方式复制和只读 SQLite WAL 读取。

## 统一主线回归

本机定制版和 GitHub main 以同一次合并为起点。后续从合并后的分支继续，保留应用身份、快捷方式、超级面板、稿纸、文件搜索和语音助手的现有数据。主框先同步显示本地命中，再由应用专用 Worker 补充拼音匹配。只接纳当前索引中的目标，插件匹配和推送不参与普通应用查询。显式插件搜索仍使用 > 前缀。

依赖使用 pnpm 10.33。设置插件使用独立锁文件，安装时加 `--ignore-workspace`。运行 `verify.ps1` 会额外验证真实搜索线程、安装历史筛选和插件权限。语音助手独立运行 `pwsh -File tools/windows-input-helper/build.ps1 -Test`。隐藏窗口测试使用临时目录及模拟提供商，截图仅按当次授权开启。切换仍须先退出正在使用的版本，并在原发布目录核对清单和备份。
