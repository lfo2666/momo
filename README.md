# MOMO Archive CloudRun API

这是 MOMO档案馆微信小程序的微信云托管 Express 后端。

接口：

- `GET /health`
- `POST /api/uploadImage`
- `POST /api/generatePoster`

## 环境变量

在微信云托管控制台的服务环境变量里配置：

```bash
API_KEY=your_modelscope_api_key
MODELSCOPE_API_BASE=https://api-inference.modelscope.cn/v1/images/generations
Z_IMAGE_MODEL=Tongyi-MAI/Z-Image-Turbo
Z_IMAGE_TIMEOUT_MS=45000
Z_IMAGE_MAX_POLLS=18
Z_IMAGE_POLL_INTERVAL_MS=2500
Z_IMAGE_RETRIES=2

COS_SECRET_ID=your_tencent_cloud_secret_id
COS_SECRET_KEY=your_tencent_cloud_secret_key
COS_BUCKET=your-bucket-1250000000
COS_REGION=ap-shanghai
COS_PUBLIC_DOMAIN=
COS_UPLOAD_DIR=momo-archive/uploads
COS_MAX_SIZE_MB=8
```

## 小程序配置

服务部署成功后，把云托管公网 HTTPS 地址填入小程序：

```js
module.exports = {
  posterApiUrl: "https://your-cloudrun-domain/api/generatePoster",
  uploadImageApiUrl: "https://your-cloudrun-domain/api/uploadImage"
};
```

文件位置：

```txt
momo-archive-miniprogram/config/api.js
```

## 注意

COS 返回的图片 URL 需要能被 ModelScope 访问。推荐让上传目录具备公网读取能力，或者配置 `COS_PUBLIC_DOMAIN` 为已绑定的 CDN/公开域名。
