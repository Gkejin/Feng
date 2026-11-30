import { describe, expect, it } from 'vitest';
import { fileSizeText, splitAttachments, withAttachments } from './attachments';

describe('附件随消息走', () => {
  it('正文和附件拼起来再拆开，原样回来', () => {
    const files = [
      { name: '需求.txt', path: 'D:\\工作\\需求.txt' },
      { name: '截图.png', path: 'C:\\Users\\me\\截图.png' },
    ];
    const text = withAttachments('看一下这两个', files);
    expect(text).toBe(
      '看一下这两个\n\n[附件:需求.txt:D:\\工作\\需求.txt]\n[附件:截图.png:C:\\Users\\me\\截图.png]',
    );
    expect(splitAttachments(text)).toEqual({ body: '看一下这两个', files });
  });

  it('只发附件时正文是空的', () => {
    const text = withAttachments('', [{ name: 'a.md', path: 'D:\\a.md' }]);
    expect(splitAttachments(text)).toEqual({
      body: '',
      files: [{ name: 'a.md', path: 'D:\\a.md' }],
    });
  });

  it('正文中间像附件的一行不拆，只拆末尾的', () => {
    const text = '[附件:x.md:D:\\x.md]\n然后呢';
    expect(splitAttachments(text)).toEqual({ body: text, files: [] });
  });

  it('大小写到 B、KB、MB，数和单位之间空一格', () => {
    expect(fileSizeText(900)).toBe('900 B');
    expect(fileSizeText(2048)).toBe('2 KB');
    expect(fileSizeText(3 * 1024 * 1024)).toBe('3.0 MB');
  });
});
