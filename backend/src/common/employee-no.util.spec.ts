import { generateEmployeeNo, generateUniqueEmployeeNo } from './employee-no.util';

describe('employee-no.util 随机工号', () => {
  it('生成 4 位大写字母 + 4 位数字，且排除 I/O/0/1', () => {
    for (let i = 0; i < 300; i++) {
      const no = generateEmployeeNo();
      expect(no).toMatch(/^[A-HJ-NP-Z]{4}[2-9]{4}$/);
      expect(no).not.toMatch(/[IO01]/);
    }
  });

  it('生成结果全局唯一，冲突时自动重试', async () => {
    const exists = jest
      .fn<Promise<boolean>, [string]>()
      .mockResolvedValueOnce(true)
      .mockResolvedValue(false);
    const no = await generateUniqueEmployeeNo(exists);
    expect(no).toMatch(/^[A-HJ-NP-Z]{4}[2-9]{4}$/);
    expect(exists).toHaveBeenCalledTimes(2);
  });

  it('多次冲突达到上限后抛错，避免死循环', async () => {
    const exists = jest.fn().mockResolvedValue(true);
    await expect(generateUniqueEmployeeNo(exists, 3)).rejects.toThrow('生成唯一工号失败');
    expect(exists).toHaveBeenCalledTimes(3);
  });
});
