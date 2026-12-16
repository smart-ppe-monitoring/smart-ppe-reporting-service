import { PrismaClient as ReportingPrismaClient } from "@prisma/client-reporting";
import { DEFAULT_REPORT_TEMPLATES } from "../src/common/constants/reporting.constant";

const prisma = new ReportingPrismaClient();

async function main() {
  console.log("[Seed] Khởi tạo các mẫu báo cáo chuẩn cho smart-ppe-reporting-service...");

  for (const tmpl of DEFAULT_REPORT_TEMPLATES) {
    const upserted = await prisma.reportTemplate.upsert({
      where: { code: tmpl.code },
      update: {},
      create: {
        code: tmpl.code,
        name: tmpl.name,
        description: tmpl.description,
        fileType: tmpl.fileType,
        version: tmpl.version,
        status: tmpl.status,
      },
    });
    console.log(`[Seed] ✅ Đã lưu mẫu báo cáo: ${upserted.code} - ${upserted.name} (${upserted.fileType})`);
  }

  // Khởi tạo Model AI chuẩn nếu chưa có
  const defaultModel = await prisma.aiModel.upsert({
    where: { code: "YOLO_PPE_V11" },
    update: {},
    create: {
      code: "YOLO_PPE_V11",
      name: "YOLOv11 Real-time PPE Detector",
      modelType: "OBJECT_DETECTION",
      description: "Mô hình nhận diện nón bảo hộ, áo phản quang và người trong công trường xây dựng",
      status: "ACTIVE",
    },
  });

  await prisma.aiModelVersion.upsert({
    where: {
      modelId_version: {
        modelId: defaultModel.id,
        version: "1.0.0",
      },
    },
    update: {},
    create: {
      modelId: defaultModel.id,
      version: "1.0.0",
      framework: "PyTorch",
      inputSize: "640x640",
      status: "DEPLOYED",
      modelPath: "models/yolo11s_joint_phase3.pt",
      deployedAt: new Date(),
    },
  });
  console.log(`[Seed] ✅ Đã cấu hình mô hình AI mặc định: YOLO_PPE_V11 v1.0.0 (DEPLOYED)`);

  const migratedLegacyPaths = await prisma.aiModelVersion.updateMany({
    where: {
      modelId: defaultModel.id,
      modelPath: "models/yolo_ppe_v11.pt",
    },
    data: {
      modelPath: "models/yolo11s_joint_phase3.pt",
    },
  });
  if (migratedLegacyPaths.count > 0) {
    console.log(
      `[Seed] ♻️ Đã tự động nâng ${migratedLegacyPaths.count} phiên bản model cũ từ models/yolo_ppe_v11.pt sang models/yolo11s_joint_phase3.pt`,
    );
  }

  console.log("[Seed] Hoàn tất quá trình seed dữ liệu!");
}

main()
  .catch((e) => {
    console.error("[Seed] Thất bại:", e);
    process.exit(1);
  })
  .finally(async () => {
    await prisma.$disconnect();
  });

