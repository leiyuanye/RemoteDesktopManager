/** 腾讯云轻量应用服务器常用地域（连接编辑页地域下拉） */
export const CLOUD_REGION_OPTIONS: Array<{ value: string; label: string }> = [
  { value: 'ap-guangzhou', label: '广州 ap-guangzhou' },
  { value: 'ap-shanghai', label: '上海 ap-shanghai' },
  { value: 'ap-beijing', label: '北京 ap-beijing' },
  { value: 'ap-chengdu', label: '成都 ap-chengdu' },
  { value: 'ap-chongqing', label: '重庆 ap-chongqing' },
  { value: 'ap-nanjing', label: '南京 ap-nanjing' },
  { value: 'ap-hongkong', label: '中国香港 ap-hongkong' },
  { value: 'ap-singapore', label: '新加坡 ap-singapore' },
  { value: 'ap-shanghai-fsi', label: '上海金融 ap-shanghai-fsi' },
  { value: 'ap-beijing-fsi', label: '北京金融 ap-beijing-fsi' }
]

/** 未填写地域时的默认值 */
export const DEFAULT_CLOUD_REGION = 'ap-guangzhou'
