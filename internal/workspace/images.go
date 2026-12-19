package workspace

import (
	"bytes"
	"context"
	"crypto/sha256"
	"database/sql"
	"errors"
	"image"
	_ "image/gif"
	_ "image/jpeg"
	"image/png"
	"path"
	"strings"
	"unicode"

	"golang.org/x/image/draw"
	_ "golang.org/x/image/webp"
)

const imageSchema = `
CREATE TABLE task_images (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  task_id INTEGER NOT NULL REFERENCES tasks(id) ON DELETE CASCADE,
  name TEXT NOT NULL,
  mime TEXT NOT NULL,
  original BLOB NOT NULL,
  thumbnail BLOB NOT NULL
);
CREATE INDEX task_images_by_task ON task_images(task_id, id);
PRAGMA user_version = 3;
`

const (
	MaxImageBytes  = 10 * 1024 * 1024
	maxImages      = 8
	maxImagePixels = 25_000_000
	thumbnailSide  = 320
)

type TaskImage struct {
	ID   int64  `json:"id"`
	Name string `json:"name"`
}

func readTaskImages(ctx context.Context, tx *sql.Tx, taskID int64) ([]TaskImage, error) {
	rows, err := tx.QueryContext(ctx, "SELECT id, name FROM task_images WHERE task_id = ? ORDER BY id", taskID)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	var images []TaskImage
	for rows.Next() {
		var item TaskImage
		if err := rows.Scan(&item.ID, &item.Name); err != nil {
			return nil, err
		}
		images = append(images, item)
	}
	return images, rows.Err()
}

func taskImageConfig(data []byte) (image.Config, string, error) {
	config, format, err := image.DecodeConfig(bytes.NewReader(data))
	if err != nil {
		return image.Config{}, "", InvalidInput("无法读取图片，请使用 PNG、JPEG、WebP 或 GIF。")
	}
	if config.Width < 1 || config.Height < 1 || config.Width > maxImagePixels/config.Height {
		return image.Config{}, "", InvalidInput("图片不能超过 2500 万像素。")
	}
	return config, "image/" + format, nil
}

func makeThumbnail(data []byte) (string, []byte, error) {
	config, mime, err := taskImageConfig(data)
	if err != nil {
		return "", nil, err
	}
	original, _, err := image.Decode(bytes.NewReader(data))
	if err != nil {
		return "", nil, InvalidInput("图片文件不完整，无法打开。")
	}
	width, height := config.Width, config.Height
	side := max(width, height)
	if side > thumbnailSide {
		width = max(1, thumbnailSide*width/side)
		height = max(1, thumbnailSide*height/side)
	}
	preview := image.NewNRGBA(image.Rect(0, 0, width, height))
	draw.ApproxBiLinear.Scale(preview, preview.Bounds(), original, original.Bounds(), draw.Src, nil)
	var encoded bytes.Buffer
	encoder := png.Encoder{CompressionLevel: png.BestSpeed}
	if err := encoder.Encode(&encoded, preview); err != nil {
		return "", nil, err
	}
	return mime, encoded.Bytes(), nil
}

func imageName(name string) string {
	name = path.Base(strings.ReplaceAll(name, "\\", "/"))
	name = strings.TrimSpace(strings.Map(func(r rune) rune {
		if unicode.IsControl(r) {
			return -1
		}
		return r
	}, name))
	if name == "" || name == "." || name == ".." || name == "/" {
		return "图片"
	}
	if characters := []rune(name); len(characters) > 140 {
		return string(characters[:140])
	}
	return name
}

func (s *Store) AddTaskImage(ctx context.Context, taskID int64, name string, data []byte) (Change, error) {
	return s.AddTaskImageWithReceipt(ctx, taskID, name, data, ImageWriteRequest{})
}

func (s *Store) AddTaskImageWithReceipt(ctx context.Context, taskID int64, name string, data []byte, request ImageWriteRequest) (Change, error) {
	if err := request.validate(false); err != nil {
		return Change{}, err
	}
	if len(data) == 0 || len(data) > MaxImageBytes {
		return Change{}, InvalidInput("请选择不超过 10 MB 的图片。")
	}
	mime, preview, err := makeThumbnail(data)
	if err != nil {
		return Change{}, err
	}
	name = imageName(name)
	input := struct {
		ClientID string
		Name     string
		Digest   [sha256.Size]byte
	}{ClientID: request.ClientID, Name: name}
	if request.RequestID != "" {
		input.Digest = sha256.Sum256(data)
	}
	return s.writeTaskChange(ctx, request.RequestID, "add-image", taskID, input, func(tx *sql.Tx) (Change, error) {
		if err := checkImageRoom(ctx, tx, taskID, 1); err != nil {
			return Change{}, err
		}
		var id int64
		err := tx.QueryRowContext(ctx, `INSERT INTO task_images(task_id, name, mime, original, thumbnail) VALUES (?, ?, ?, ?, ?)
			RETURNING id`, taskID, name, mime, data, preview).Scan(&id)
		if err != nil || request.ClientID == "" {
			return Change{}, err
		}
		if _, err := tx.ExecContext(ctx, "INSERT INTO temp.task_image_history (id, task_id, client_id) VALUES (?, ?, ?)",
			id, taskID, request.ClientID); err != nil {
			return Change{}, err
		}
		return imageChange(ctx, tx, taskID, []int64{id}, true)
	})
}

func (s *Store) TaskImage(ctx context.Context, taskID, imageID int64, thumbnail bool) (TaskImage, string, []byte, error) {
	columns := "name, mime, original"
	if thumbnail {
		columns = "name, 'image/png', thumbnail"
	}
	item := TaskImage{ID: imageID}
	var mime string
	var data []byte
	err := s.reader().QueryRowContext(ctx, "SELECT "+columns+" FROM task_images WHERE task_id = ? AND id = ?", taskID, imageID).
		Scan(&item.Name, &mime, &data)
	if errors.Is(err, sql.ErrNoRows) {
		err = ErrNotFound
	}
	return item, mime, data, err
}

func (s *Store) DeleteTaskImage(ctx context.Context, taskID, imageID int64) (Change, error) {
	return s.DeleteTaskImageWithReceipt(ctx, taskID, imageID, ImageWriteRequest{})
}

func (s *Store) DeleteTaskImageWithReceipt(ctx context.Context, taskID, imageID int64, request ImageWriteRequest) (Change, error) {
	if err := request.validate(false); err != nil {
		return Change{}, err
	}
	input := struct {
		ClientID string
		ImageID  int64
	}{request.ClientID, imageID}
	return s.writeTaskChange(ctx, request.RequestID, "remove-image", taskID, input, func(tx *sql.Tx) (Change, error) {
		if request.ClientID != "" {
			if err := detachImage(ctx, tx, taskID, imageID, request.ClientID); err != nil {
				return Change{}, err
			}
			change, err := imageChange(ctx, tx, taskID, []int64{imageID}, false)
			if err != nil {
				return Change{}, err
			}
			return change, trimImageHistory(ctx, tx)
		}
		if err := deleteImageRow(ctx, tx, taskID, imageID); err != nil {
			return Change{}, err
		}
		_, err := tx.ExecContext(ctx, "DELETE FROM temp.task_image_history WHERE id = ?", imageID)
		return Change{}, err
	})
}
