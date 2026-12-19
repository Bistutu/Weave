package workspace

import (
	"bytes"
	"context"
	"crypto/sha256"
	"database/sql"
	"errors"
)

const backupReceiptSchema = `
CREATE TABLE backup_import_receipts (
  request_id TEXT PRIMARY KEY,
  fingerprint BLOB NOT NULL CHECK (length(fingerprint) = 32),
  revision INTEGER NOT NULL,
  projects INTEGER NOT NULL,
  tasks INTEGER NOT NULL,
  images INTEGER NOT NULL
) WITHOUT ROWID;
PRAGMA user_version = 5;
`

type BackupImportRequest struct {
	ID          string
	Fingerprint [sha256.Size]byte
}

var ErrBackupImportConflict = errors.New("这次导入编号已用于另一份备份。请重新选择要导入的文件。")

func ValidateBackupImportID(id string) error {
	if !taskOperationUUID.MatchString(id) {
		return InvalidInput("备份导入编号格式不正确。")
	}
	return nil
}

type backupReceiptQuery interface {
	QueryRowContext(context.Context, string, ...any) *sql.Row
}

func readBackupReceipt(ctx context.Context, db backupReceiptQuery, id string) (BackupImport, []byte, error) {
	var receipt BackupImport
	var fingerprint []byte
	err := db.QueryRowContext(ctx, `SELECT fingerprint, revision, projects, tasks, images
		FROM backup_import_receipts WHERE request_id = ?`, id).
		Scan(&fingerprint, &receipt.Revision, &receipt.Projects, &receipt.Tasks, &receipt.Images)
	return receipt, fingerprint, err
}

func (s *Store) BackupImportReceipt(ctx context.Context, id string) (BackupImport, bool, error) {
	if err := ValidateBackupImportID(id); err != nil {
		return BackupImport{}, false, err
	}
	receipt, _, err := readBackupReceipt(ctx, s.reader(), id)
	if errors.Is(err, sql.ErrNoRows) {
		return BackupImport{}, false, nil
	}
	return receipt, err == nil, err
}

func replayBackupImport(ctx context.Context, db backupReceiptQuery, request BackupImportRequest) (BackupImport, bool, error) {
	receipt, fingerprint, err := readBackupReceipt(ctx, db, request.ID)
	switch {
	case errors.Is(err, sql.ErrNoRows):
		return BackupImport{}, false, nil
	case err != nil:
		return BackupImport{}, false, err
	case !bytes.Equal(fingerprint, request.Fingerprint[:]):
		return BackupImport{}, false, ErrBackupImportConflict
	default:
		return receipt, true, nil
	}
}

func saveBackupReceipt(ctx context.Context, tx *sql.Tx, request BackupImportRequest, receipt BackupImport) error {
	advance := 0
	if receipt.Projects > 0 {
		advance = 1
	}
	// The import and its result share the transaction that advances the workspace revision.
	_, err := tx.ExecContext(ctx, `INSERT INTO backup_import_receipts
		SELECT ?, ?, revision + ?, ?, ?, ? FROM workspace_meta`, request.ID, request.Fingerprint[:],
		advance, receipt.Projects, receipt.Tasks, receipt.Images)
	return err
}
