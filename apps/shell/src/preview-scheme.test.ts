import { describe, expect, it } from 'vitest';
import {
  CHROMIUM_PDF_VIEWER_EXTENSION_ID,
  contentTypeOf,
  isAbsoluteLocalPath,
  isAllowedPreviewUrl,
  isPdfViewerExtensionUrl,
  isPreviewResourcePath,
  openableWithDefaultApp,
  parsePreviewFilePath,
  parseLocalAppUrl,
  previewKindOf,
  previewSchemePrivileges,
  previewUrlForFile,
} from './preview-scheme';

describe('预览协议：地址与路径互转', () => {
  it('Windows 绝对路径编成 preview://local，冒号与空格都不打坏地址', () => {
    expect(previewUrlForFile('C:\\工作\\报告 v2.html')).toBe(
      'preview://local/C%3A/%E5%B7%A5%E4%BD%9C/%E6%8A%A5%E5%91%8A%20v2.html',
    );
    expect(parsePreviewFilePath(previewUrlForFile('C:\\工作\\报告 v2.html'))).toBe(
      'C:/工作/报告 v2.html',
    );
  });

  it('POSIX 绝对路径原样还回来', () => {
    expect(parsePreviewFilePath(previewUrlForFile('/home/me/a.png'))).toBe('/home/me/a.png');
  });

  it('相对路径、别的协议、穿路段、二次编码都不认', () => {
    expect(parsePreviewFilePath('preview://local/a.html')).toBeNull();
    expect(parsePreviewFilePath('https://example.com/a.html')).toBeNull();
    expect(parsePreviewFilePath('preview://local/C%3A/a/%2e%2e/b.html')).toBeNull();
    // 「..」在 URL 里就被消掉了，只在原目录里回退，出不了盘符；真出了盘符的地址不算来源。
    expect(parsePreviewFilePath('preview://local/C%3A/a/../b.html')).toBe('C:/b.html');
    expect(parsePreviewFilePath('preview://local/C%3A/../b.html')).toBeNull();
    expect(parsePreviewFilePath('preview://local/C%3A/a%2520b.html')).toBeNull();
    expect(parsePreviewFilePath('')).toBeNull();
    expect(isAllowedPreviewUrl('preview://local/C%3A/a.html')).toBe(true);
    expect(isAllowedPreviewUrl('preview://other/C%3A/a.html')).toBe(false);
  });
});

describe('预览协议：类型与内容类型', () => {
  it('网页和图片能预览，别的不算', () => {
    expect(previewKindOf('C:\\a\\index.HTML')).toBe('html');
    expect(previewKindOf('a.htm')).toBe('html');
    expect(previewKindOf('a.jpeg')).toBe('image');
    expect(previewKindOf('a.svg')).toBe('image');
    expect(previewKindOf('a.pdf')).toBe('pdf');
    expect(previewKindOf('a.txt')).toBeNull();
    expect(previewKindOf('')).toBeNull();
  });

  it('按扩展名给内容类型，认不出的当二进制流', () => {
    expect(contentTypeOf('a.html')).toContain('text/html');
    expect(contentTypeOf('a.png')).toBe('image/png');
    expect(contentTypeOf('a.pdf')).toBe('application/pdf');
    expect(contentTypeOf('a.unknown')).toBe('application/octet-stream');
  });

  it('协议按标准安全方案注册', () => {
    expect(previewSchemePrivileges()).toEqual([
      { scheme: 'preview', privileges: { standard: true, secure: true, supportFetchAPI: true } },
    ]);
  });
});

describe('本机路径交给系统', () => {
  it('只认完整路径：盘符、网络共享、POSIX 根', () => {
    expect(isAbsoluteLocalPath('C:\\work\\a.txt')).toBe(true);
    expect(isAbsoluteLocalPath('d:/a')).toBe(true);
    expect(isAbsoluteLocalPath('\\\\server\\share\\a.txt')).toBe(true);
    expect(isAbsoluteLocalPath('/home/me/a.txt')).toBe(true);
    expect(isAbsoluteLocalPath('work\\a.txt')).toBe(false);
    expect(isAbsoluteLocalPath('C:a.txt')).toBe(false);
    expect(isAbsoluteLocalPath('')).toBe(false);
  });

  it('只把看的类型交默认程序，能直接执行的不放', () => {
    expect(openableWithDefaultApp('C:\\a\\说明.TXT')).toBe(true);
    expect(openableWithDefaultApp('a.docx')).toBe(true);
    expect(openableWithDefaultApp('a.zip')).toBe(true);
    for (const name of ['a.exe', 'a.bat', 'a.cmd', 'a.ps1', 'a.vbs', 'a.js', 'a.lnk', 'a.msi']) {
      expect(openableWithDefaultApp(name)).toBe(false);
    }
    expect(openableWithDefaultApp('没有扩展名')).toBe(false);
    expect(openableWithDefaultApp('')).toBe(false);
  });
});

describe('预览协议：只给当前文件所在的文件夹与子文件夹', () => {
  it('当前文件、同目录资源和子目录资源放行', () => {
    expect(isPreviewResourcePath('C:\\work\\a.html', 'C:\\work\\a.html')).toBe(true);
    expect(isPreviewResourcePath('C:\\work\\a.html', 'C:\\work\\style.css')).toBe(true);
    expect(isPreviewResourcePath('C:\\work\\a.html', 'C:\\work\\assets\\app.css')).toBe(true);
    expect(isPreviewResourcePath('C:\\work\\a.html', 'C:\\work\\img\\pic.png')).toBe(true);
    expect(isPreviewResourcePath('C:\\work\\a.html', 'C:\\work\\child.html')).toBe(true);
  });

  it('文件夹外与空来源拒绝，大小写不敏感', () => {
    expect(isPreviewResourcePath('C:\\work\\a.html', 'C:\\other\\style.css')).toBe(false);
    expect(isPreviewResourcePath('C:\\work\\a.html', 'C:\\workaway\\x.css')).toBe(false);
    expect(isPreviewResourcePath('', 'C:\\work\\a.html')).toBe(false);
    expect(isPreviewResourcePath('C:\\Work\\a.html', 'c:\\work\\assets\\STYLE.CSS')).toBe(true);
  });

  it('盘根与共享根下的文件只放它一个，不放整棵子树', () => {
    expect(isPreviewResourcePath('C:\\a.html', 'C:\\a.html')).toBe(true);
    expect(isPreviewResourcePath('C:\\a.html', 'C:\\Windows\\win.ini')).toBe(false);
    expect(isPreviewResourcePath('C:\\a.html', 'C:\\other.css')).toBe(false);
    expect(
      isPreviewResourcePath('\\\\server\\share\\a.html', '\\\\server\\share\\secret.txt'),
    ).toBe(false);
    expect(isPreviewResourcePath('C:\\work\\a.html', 'C:\\work\\style.css')).toBe(true);
  });
});

describe('本机应用地址', () => {
  it('localhost、127.0.0.1 与 IPv6 回环可预览', () => {
    expect(parseLocalAppUrl('http://localhost:3000/app')).toBe('http://localhost:3000/app');
    expect(parseLocalAppUrl('http://127.0.0.1:8080')).toBe('http://127.0.0.1:8080/');
    expect(parseLocalAppUrl('http://[::1]:3000')).toBe('http://[::1]:3000/');
  });

  it('回环等价写法、IPv4 映射、根点 localhost 与凭据都放行', () => {
    expect(parseLocalAppUrl('http://127.1:3000')).toBe('http://127.0.0.1:3000/');
    expect(parseLocalAppUrl('http://0177.0.0.1:3000')).toBe('http://127.0.0.1:3000/');
    expect(parseLocalAppUrl('http://%31%32%37.0.0.1:3000')).toBe('http://127.0.0.1:3000/');
    expect(parseLocalAppUrl('http://[::ffff:127.0.0.1]:3000')).toBe('http://[::ffff:7f00:1]:3000/');
    expect(parseLocalAppUrl('http://localhost.:3000')).toBe('http://localhost:3000/');
    expect(parseLocalAppUrl('http://user:pass@localhost:3000')).toBe(
      'http://user:pass@localhost:3000/',
    );
  });

  it('外网、局域网、0.0.0.0、别的协议与混淆主机都拒', () => {
    expect(parseLocalAppUrl('https://example.com')).toBeNull();
    expect(parseLocalAppUrl('http://192.168.1.2:3000')).toBeNull();
    expect(parseLocalAppUrl('http://0.0.0.0:3000')).toBeNull();
    expect(parseLocalAppUrl('file:///C:/a.html')).toBeNull();
    expect(parseLocalAppUrl('http://localhost:3000@evil.com')).toBeNull();
    expect(parseLocalAppUrl('http://localhost.evil.com')).toBeNull();
    expect(parseLocalAppUrl('不是地址')).toBeNull();
  });
});

describe('本机网页失败文案', () => {
  it('没连上时写完整地址与下一步，不冒充文件损坏', async () => {
    const { previewFailure } = await import('./preview-state');
    const failure = previewFailure('load-failed', 'http://localhost:3000/page2');
    expect(failure.title).toBe('打不开这个网页');
    expect(failure.message).toBe('没连上 http://localhost:3000/page2，确认应用在跑，再点重试');
  });

  it('失败文案剥掉网址里的用户名与密码', async () => {
    const { previewFailure } = await import('./preview-state');
    const failure = previewFailure('load-failed', 'http://user:secret@127.0.0.1:3000/login');
    expect(failure.message).toBe('没连上 http://127.0.0.1:3000/login，确认应用在跑，再点重试');
    expect(failure.filePath).toBe('http://127.0.0.1:3000/login');
    expect(JSON.stringify(failure)).not.toContain('secret');
    expect(JSON.stringify(failure)).not.toContain('user:');
  });
});

describe('Chromium PDF 查看器扩展子帧地址校验', () => {
  it('只认内置 PDF 查看器扩展 origin，其他扩展、伪造路径和别的协议一概拒', () => {
    expect(
      isPdfViewerExtensionUrl(`chrome-extension://${CHROMIUM_PDF_VIEWER_EXTENSION_ID}/index.html`),
    ).toBe(true);
    expect(
      isPdfViewerExtensionUrl(`chrome-extension://${CHROMIUM_PDF_VIEWER_EXTENSION_ID}/a-b-c`),
    ).toBe(true);
    expect(
      isPdfViewerExtensionUrl('chrome-extension://aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa/index.html'),
    ).toBe(false);
    expect(isPdfViewerExtensionUrl(`https://${CHROMIUM_PDF_VIEWER_EXTENSION_ID}/index.html`)).toBe(
      false,
    );
    expect(
      isPdfViewerExtensionUrl(`preview://local/${CHROMIUM_PDF_VIEWER_EXTENSION_ID}/index.html`),
    ).toBe(false);
    expect(isPdfViewerExtensionUrl('not-a-url')).toBe(false);
  });
});
