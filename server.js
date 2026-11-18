const express = require('express');
const multer = require('multer');
const { google } = require('googleapis');
const fs = require('fs');
const path = require('path');

const app = express();
const upload = multer({ dest: 'temp_uploads/' });

app.use(express.json());
app.use(express.static('public'));

// 1. Cấu hình Google Drive API từ biến môi trường trên Railway
const credentials = JSON.parse(process.env.GOOGLE_SERVICE_ACCOUNT_JSON);
const ROOT_FOLDER_ID = process.env.DRIVE_ROOT_FOLDER_ID;

const auth = new google.auth.GoogleAuth({
  credentials,
  scopes: ['https://www.googleapis.com/auth/drive']
});
const drive = google.drive({ version: 'v3', auth });

// Dữ liệu lưu tạm trên RAM (hoặc gắn Railway Volume vào /data để lưu vĩnh viễn danh sách lớp)
const DATA_DIR = process.env.DATA_DIR || __dirname;
const DB_FILE = path.join(DATA_DIR, 'database.json');

function loadDB() {
  if (!fs.existsSync(DB_FILE)) {
    const initialData = {
      classes: {
        "3A": ["Nguyễn Văn An", "Trần Thị Bình", "Lê Hoàng Cường", "Phạm Minh Duy"],
        "3B": ["Hoàng Gia Bảo", "Vũ Ngọc Diệp", "Đặng Tuấn Kiệt"]
      },
      weeks: [], // { id, name, driveFolderId }
      submissions: [] // { weekId, className, studentName, fileName, driveLink, submittedAt }
    };
    fs.writeFileSync(DB_FILE, JSON.stringify(initialData, null, 2));
  }
  return JSON.parse(fs.readFileSync(DB_FILE));
}

function saveDB(data) {
  fs.writeFileSync(DB_FILE, JSON.stringify(data, null, 2));
}

// API lấy toàn bộ dữ liệu (Lớp, Tuần, Trạng thái nộp)
app.get('/api/data', (req, res) => {
  res.json(loadDB());
});

// API Giáo viên tạo thư mục TUAN xx (Tạo đồng thời trên Google Drive)
app.post('/api/weeks', async (req, res) => {
  try {
    const { weekName } = req.body; // VD: "TUAN 12"
    const db = loadDB();

    // Tạo folder trên Google Drive
    const folderMeta = {
      name: weekName,
      mimeType: 'application/vnd.google-apps.folder',
      parents: [ROOT_FOLDER_ID]
    };
    const folder = await drive.files.create({
      resource: folderMeta,
      fields: 'id'
    });

    const newWeek = {
      id: Date.now().toString(),
      name: weekName,
      driveFolderId: folder.data.id
    };

    db.weeks.push(newWeek);
    saveDB(db);
    res.json({ success: true, week: newWeek });
  } catch (err) {
    console.error(err);
    res.status(500).json({ error: 'Lỗi khi tạo thư mục trên Google Drive' });
  }
});

// API Giáo viên cập nhật danh sách học sinh theo lớp
app.post('/api/classes', (req, res) => {
  const { className, students } = req.body;
  const db = loadDB();
  db.classes[className] = students;
  saveDB(db);
  res.json({ success: true });
});

// API Học sinh nộp bài -> Đẩy thẳng lên Google Drive
app.post('/api/submit', upload.single('file'), async (req, res) => {
  try {
    const { weekId, className, studentName } = req.body;
    const file = req.file;
    if (!file) return res.status(400).json({ error: 'Chưa chọn tệp bài làm' });

    const db = loadDB();
    const week = db.weeks.find(w => w.id === weekId);
    if (!week) return res.status(404).json({ error: 'Không tìm thấy thư mục tuần' });

    // Đổi tên file chuẩn: 3A_NguyenVanAn_BaiTap.docx
    const cleanFileName = `${className}_${studentName}_${file.originalname}`;

    // Upload lên Google Drive vào đúng thư mục TUAN xx
    const response = await drive.files.create({
      resource: {
        name: cleanFileName,
        parents: [week.driveFolderId]
      },
      media: {
        mimeType: file.mimetype,
        body: fs.createReadStream(file.path)
      },
      fields: 'id, webViewLink'
    });

    // Xóa file tạm trên Railway ngay sau khi đẩy lên Drive xong
    fs.unlinkSync(file.path);

    // Cập nhật trạng thái đã nộp (ghi đè nếu học sinh nộp lại bài mới)
    db.submissions = db.submissions.filter(
      s => !(s.weekId === weekId && s.className === className && s.studentName === studentName)
    );
    db.submissions.push({
      weekId,
      className,
      studentName,
      fileName: cleanFileName,
      driveLink: response.data.webViewLink,
      submittedAt: new Date().toLocaleString('vi-VN', { timeZone: 'Asia/Ho_Chi_Minh' })
    });
    saveDB(db);

    res.json({ success: true, fileName: cleanFileName });
  } catch (err) {
    console.error(err);
    if (req.file && fs.existsSync(req.file.path)) fs.unlinkSync(req.file.path);
    res.status(500).json({ error: 'Lỗi khi tải bài lên Google Drive' });
  }
});

const PORT = process.env.PORT || 3000;
app.listen(PORT, () => console.log(`Server chạy tại cổng ${PORT}`));